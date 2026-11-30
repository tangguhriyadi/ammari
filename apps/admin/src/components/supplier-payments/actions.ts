"use server";

import { z } from "zod";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { addUploadedAttachment } from "@/lib/attachments/add-upload";
import { findAttachmentHashUses } from "@/lib/attachments/duplicates";
import { ATTACHMENT_MANAGE_PERMISSIONS, ATTACHMENT_MESSAGES } from "@/lib/attachments/rules";
import { ActionError } from "@/lib/errors";
import { fieldErrorsOf, firstIssue, text, uploadedFile } from "@/lib/supplier-payments/form-input";
import { MAX_REASON_LENGTH, PAYMENT_MESSAGES, supplierPaymentExists, voidSupplierPayment } from "@/lib/supplier-payments/payment-records";

// The supplier-payment actions that do not depend on what the payment settles
// (docs/plans/purchase-payments.md §7, §8): voiding, the duplicate-proof lookup and "Tambah
// lampiran" (books-from-october.md S9). All need
// supplier_payments.manage + finance.view_profit, re-checked here on every call. Recording lives
// with its target (purchases/payment-actions.ts, production/payment-actions.ts).

const PAYMENT_KEYS = ["supplier_payments.manage", "finance.view_profit"] as const;
// Every page that shows payment state. /suppliers shows no payment data until S5 (supplier utang).
const PAYMENT_SECTIONS = ["/purchases", "/production"] as const;

const voidSchema = z.object({
  id: z.string().uuid(PAYMENT_MESSAGES.paymentNotFound),
  reason: z.string().trim().min(1, PAYMENT_MESSAGES.reasonRequired).max(MAX_REASON_LENGTH, PAYMENT_MESSAGES.reasonTooLong),
});

/** "Batalkan pembayaran" (P6): void once, with a required reason, whatever the payment settles. */
export async function voidSupplierPaymentAction(input: z.input<typeof voidSchema>): Promise<ActionResult> {
  const session = await requireAllPermissions(PAYMENT_KEYS);
  const parsed = voidSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await voidSupplierPayment(parsed.data.id, parsed.data.reason, session.staffUser.id);
    revalidateAdmin(...PAYMENT_SECTIONS);
    return undefined;
  });
}

const addSchema = z.object({ paymentId: z.string().uuid(PAYMENT_MESSAGES.paymentNotFound), description: z.string() });

/** "Tambah lampiran" on a payment, and the second and later files of a new one: one file per call
 * (books-from-october.md §6.1, B11). Any time, also on a voided payment and in a closed month. The
 * record type is fixed here, never sent by the client. */
export async function addSupplierPaymentAttachmentAction(formData: FormData): Promise<ActionResult> {
  const session = await requireAllPermissions(ATTACHMENT_MANAGE_PERMISSIONS.supplier_payment);
  const parsed = addSchema.safeParse({ paymentId: text(formData, "paymentId") ?? "", description: text(formData, "description") ?? "" });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error), fieldErrors: fieldErrorsOf(parsed.error) };
  const upload = uploadedFile(formData, "file", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { file: upload.error } };
  return runAction(async () => {
    // Read-only, before storing anything, so a stale id leaves no unreferenced object behind.
    if (!(await supplierPaymentExists(parsed.data.paymentId))) throw new ActionError(PAYMENT_MESSAGES.paymentNotFound);
    await addUploadedAttachment({ type: "supplier_payment", id: parsed.data.paymentId }, upload.file, parsed.data.description, session.staffUser.id);
    revalidateAdmin(...PAYMENT_SECTIONS);
    return undefined;
  });
}

/** §8 step 4: advisory only. The hash is of the exact bytes the browser is about to upload. Every
 * attachment is looked at (books-from-october.md §6.1); a record is named only to a viewer who may
 * open its files. */
export async function findDuplicateProofAction(input: { sha256: string }): Promise<ActionResult<{ documentNos: string[] }>> {
  const session = await requireAllPermissions(PAYMENT_KEYS);
  const parsed = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(input);
  if (!parsed.success) return { ok: true, data: { documentNos: [] } };
  return runAction(async () => ({ documentNos: await findAttachmentHashUses(parsed.data.sha256, session.permissionKeys) }));
}
