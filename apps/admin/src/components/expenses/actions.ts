"use server";

import { z } from "zod";
import { BUSINESS_EXPENSE_METHODS, CHANNEL_IDS, PAID_FROM_SOURCES } from "@ammari/db/schema";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { addUploadedAttachment } from "@/lib/attachments/add-upload";
import { findAttachmentHashUses } from "@/lib/attachments/duplicates";
import { ATTACHMENT_MANAGE_PERMISSIONS, ATTACHMENT_MESSAGES, normalizeAttachmentDescription } from "@/lib/attachments/rules";
import { FieldError } from "@/lib/errors";
import { expenseGroupOfKind } from "@/lib/expense-categories/catalog";
import { getSelectableExpenseCategoryAndItem } from "@/lib/expense-categories/queries";
import { EXPENSE_CATEGORY_GROUP_KEYS, EXPENSE_SCOPE_MESSAGES } from "@/lib/expenses/labels";
import { EXPENSE_MESSAGES, MAX_VOID_REASON_LENGTH, normalizeExpenseInput, recordBusinessExpense, voidBusinessExpense } from "@/lib/expenses/records";
import { PAID_FROM_MESSAGES } from "@/lib/paid-from/rules";
import { parseRupiah } from "@/lib/products/money";
import { fieldErrorsOf, firstIssue, text, uploadedFile } from "@/lib/supplier-payments/form-input";
import { processPrivateUpload } from "@/lib/supplier-payments/proof-processing";
import { storePrivateUpload } from "@/lib/supplier-payments/store-upload";

// Expense actions shared by "Iklan" (/ads) and "Biaya" (/expenses) (docs/plans/growth.md §5, §7,
// session S2; menu split: docs/plans/expense-master-data.md §3.8). Every action re-checks
// ads_expenses.manage + finance.view_profit on the server: an expense is a cost figure, and the
// proof is private. A new expense also carries the menu it was posted from, and its category's
// kind must belong to that menu.

const EXPENSE_KEYS = ATTACHMENT_MANAGE_PERMISSIONS.business_expense;

/** Both menus show Laba rugi / ROAS figures that every expense feeds, so both are refreshed. */
const EXPENSE_SECTIONS = ["/ads", "/expenses"] as const;

const recordSchema = z.object({
  // The menu the form was opened from: "marketing" (Iklan) or "operational" (Biaya).
  scope: z.enum(EXPENSE_CATEGORY_GROUP_KEYS, { message: "Menu tidak dikenal. Muat ulang halaman." }),
  expenseDate: z.string().date(EXPENSE_MESSAGES.invalidDate),
  // An expense_categories code; whether it exists and is active is checked against the table
  // (getSelectableExpenseCategoryAndItem here, the FOR SHARE lock in the write, the FK as backstop).
  category: z.string({ message: "Pilih kategori." }).trim().min(1, "Pilih kategori.").max(40, "Pilih kategori."),
  // An expense_items id, or empty for "no item". Whether it belongs to the category, is active, or
  // is required at all is checked against the table, like the category.
  itemId: z
    .union([z.literal(""), z.string().uuid("Item biaya tidak ditemukan.")], { message: "Item biaya tidak ditemukan." })
    .transform((value) => (value === "" ? null : value)),
  amount: z.string().transform((value, ctx) => {
    const parsed = parseRupiah(value);
    if (parsed === null) {
      ctx.addIssue({ code: "custom", message: EXPENSE_MESSAGES.amount });
      return z.NEVER;
    }
    return parsed;
  }),
  method: z.enum(BUSINESS_EXPENSE_METHODS, { message: "Pilih metode pembayaran." }),
  // Empty = nothing chosen: refused by normalizeExpenseInput unless the method is platform_balance.
  paidFrom: z.union([z.literal(""), z.enum(PAID_FROM_SOURCES)], { message: PAID_FROM_MESSAGES.required }).transform((value) => (value === "" ? null : value)),
  // An empty select means "no channel".
  channelId: z.union([z.literal(""), z.enum(CHANNEL_IDS)], { message: "Pilih kanal." }).transform((value) => (value === "" ? null : value)),
  campaign: z.string().optional(),
  note: z.string().optional(),
  /** Attachment #1's description (3-200 characters, checked by normalizeAttachmentDescription). */
  description: z.string(),
});

/** "Catat biaya" (plan §5): validate everything first, then process + store the proof, then ONE
 * transaction for the file row, the expense row, its attachment #1 and the audit entries. The form
 * sends further files afterwards, one at a time, with addExpenseAttachmentAction
 * (books-from-october.md §6.1). */
export async function recordBusinessExpenseAction(formData: FormData): Promise<ActionResult<{ expenseId: string; expenseNo: string }>> {
  const session = await requireAllPermissions(EXPENSE_KEYS);
  const parsed = recordSchema.safeParse({
    scope: text(formData, "scope"),
    expenseDate: text(formData, "expenseDate"),
    category: text(formData, "category"),
    itemId: text(formData, "itemId") ?? "",
    amount: text(formData, "amount") ?? "",
    method: text(formData, "method"),
    paidFrom: text(formData, "paidFrom") ?? "",
    channelId: text(formData, "channelId") ?? "",
    campaign: text(formData, "campaign"),
    note: text(formData, "note"),
    description: text(formData, "description") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error), fieldErrors: fieldErrorsOf(parsed.error) };
  const upload = uploadedFile(formData, "proof", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { proof: upload.error } };

  return runAction(async () => {
    // Every rule before storing anything, so a refused form leaves no unreferenced object. An
    // unknown or inactive category or item, an item of another category, and a missing item where
    // the category has items are refused here; the write re-checks them under a lock, so a change
    // in the moment between the two leaves the stored proof unreferenced (as any failed write
    // after storePrivateUpload does today).
    const { category } = await getSelectableExpenseCategoryAndItem(parsed.data.category, parsed.data.itemId);
    // kind never changes (prevent_expense_category_identity_change), so this holds for the write.
    if (expenseGroupOfKind(category.kind) !== parsed.data.scope) throw new FieldError("category", EXPENSE_SCOPE_MESSAGES[parsed.data.scope]);
    const input = normalizeExpenseInput(parsed.data, category);
    const description = normalizeAttachmentDescription(parsed.data.description);
    const processed = await processPrivateUpload(Buffer.from(await upload.file.arrayBuffer()), upload.file.name);
    const stored = await storePrivateUpload(processed, "expense_proof");
    const row = await recordBusinessExpense(input, stored, session.staffUser.id, undefined, description);
    revalidateAdmin(...EXPENSE_SECTIONS);
    return { expenseId: row.id, expenseNo: row.expenseNo };
  });
}

const addSchema = z.object({ expenseId: z.string().uuid(EXPENSE_MESSAGES.notFound), description: z.string() });

/** "Tambah lampiran" on an expense or ad, and the second and later files of a new one: one file per
 * call (books-from-october.md §6.1, B11). Any time, also on a voided expense and in a closed month.
 * The record type is fixed here, never sent by the client. */
export async function addExpenseAttachmentAction(formData: FormData): Promise<ActionResult> {
  const session = await requireAllPermissions(ATTACHMENT_MANAGE_PERMISSIONS.business_expense);
  const parsed = addSchema.safeParse({ expenseId: text(formData, "expenseId") ?? "", description: text(formData, "description") ?? "" });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error), fieldErrors: fieldErrorsOf(parsed.error) };
  const upload = uploadedFile(formData, "file", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { file: upload.error } };
  return runAction(async () => {
    await addUploadedAttachment({ type: "business_expense", id: parsed.data.expenseId }, upload.file, parsed.data.description, session.staffUser.id);
    revalidateAdmin(...EXPENSE_SECTIONS);
    return undefined;
  });
}

const voidSchema = z.object({
  id: z.string().uuid(EXPENSE_MESSAGES.notFound),
  reason: z.string().trim().min(1, EXPENSE_MESSAGES.reasonRequired).max(MAX_VOID_REASON_LENGTH, EXPENSE_MESSAGES.reasonTooLong),
});

/** "Batalkan" (plan G3): void once, with a required reason. */
export async function voidBusinessExpenseAction(input: z.input<typeof voidSchema>): Promise<ActionResult> {
  const session = await requireAllPermissions(EXPENSE_KEYS);
  const parsed = voidSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  return runAction(async () => {
    await voidBusinessExpense(parsed.data.id, parsed.data.reason, session.staffUser.id);
    revalidateAdmin(...EXPENSE_SECTIONS);
    return undefined;
  });
}

/** Plan §5 step 4: advisory only. The hash is of the exact bytes the browser is about to upload.
 * Every attachment is looked at; a record is named only to a viewer who may open its files. */
export async function findExpenseProofDuplicatesAction(input: { sha256: string }): Promise<ActionResult<{ documentNos: string[] }>> {
  const session = await requireAllPermissions(EXPENSE_KEYS);
  const parsed = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(input);
  if (!parsed.success) return { ok: true, data: { documentNos: [] } };
  return runAction(async () => ({ documentNos: await findAttachmentHashUses(parsed.data.sha256, session.permissionKeys) }));
}
