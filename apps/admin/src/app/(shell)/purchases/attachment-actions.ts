"use server";

import { z } from "zod";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { addUploadedAttachment } from "@/lib/attachments/add-upload";
import { findAttachmentHashUses } from "@/lib/attachments/duplicates";
import { ATTACHMENT_MANAGE_PERMISSIONS, ATTACHMENT_MESSAGES } from "@/lib/attachments/rules";
import { ActionError } from "@/lib/errors";
import { getPurchaseById } from "@/lib/inventory/purchases";
import { fieldErrorsOf, firstIssue, text, uploadedFile } from "@/lib/supplier-payments/form-input";
import { PAYMENT_MESSAGES } from "@/lib/supplier-payments/payment-records";
import { purchaseExists } from "@/lib/supplier-payments/purchase-payments";

// "Tambah lampiran" under "Pembelian" (docs/plans/books-from-october.md §6.1, §8, session S9): a PO's
// notas (0-10, Q-15) and a legacy purchase's attachments. Each action fixes the record type itself
// (a legacy purchase's from its stored row), never from the client, and re-checks that type's keys.
// "Ubah keterangan" and "Batalkan": components/attachments/actions.ts.

const NOTA_KEYS = ATTACHMENT_MANAGE_PERMISSIONS.purchase;
// Both legacy ledgers need the same keys; checked again for the stored row's own type.
const LEGACY_KEYS = ATTACHMENT_MANAGE_PERMISSIONS.legacy_purchase_fabric;
const LEGACY_NOT_FOUND = "Pembelian lama tidak ditemukan.";

const notaSchema = z.object({ purchaseId: z.string().uuid(PAYMENT_MESSAGES.purchaseNotFound), description: z.string() });

export async function addPurchaseNotaAction(formData: FormData): Promise<ActionResult> {
  const session = await requireAllPermissions(NOTA_KEYS);
  const parsed = notaSchema.safeParse({ purchaseId: text(formData, "purchaseId") ?? "", description: text(formData, "description") ?? "" });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error), fieldErrors: fieldErrorsOf(parsed.error) };
  const upload = uploadedFile(formData, "file", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { file: upload.error } };
  return runAction(async () => {
    // Read-only, before storing anything, so a stale id leaves no unreferenced object behind.
    if (!(await purchaseExists(parsed.data.purchaseId))) throw new ActionError(PAYMENT_MESSAGES.purchaseNotFound);
    await addUploadedAttachment({ type: "purchase", id: parsed.data.purchaseId }, upload.file, parsed.data.description, session.staffUser.id);
    revalidateAdmin("/purchases");
    return undefined;
  });
}

const legacySchema = z.object({ movementId: z.string().uuid(LEGACY_NOT_FOUND), description: z.string() });

export async function addLegacyPurchaseAttachmentAction(formData: FormData): Promise<ActionResult> {
  const session = await requireAllPermissions(LEGACY_KEYS);
  const parsed = legacySchema.safeParse({ movementId: text(formData, "movementId") ?? "", description: text(formData, "description") ?? "" });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error), fieldErrors: fieldErrorsOf(parsed.error) };
  const upload = uploadedFile(formData, "file", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { file: upload.error } };
  const purchase = await getPurchaseById(parsed.data.movementId);
  if (!purchase) return { ok: false, error: LEGACY_NOT_FOUND };
  const type = purchase.itemType === "fabric" ? "legacy_purchase_fabric" : "legacy_purchase_accessory";
  await requireAllPermissions(ATTACHMENT_MANAGE_PERMISSIONS[type]);
  return runAction(async () => {
    await addUploadedAttachment({ type, id: purchase.id }, upload.file, parsed.data.description, session.staffUser.id);
    revalidateAdmin("/purchases");
    return undefined;
  });
}

const hashSchema = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) });

/** Advisory only. A record is named only to a viewer who may open its files. */
async function findDuplicates(permissionKeys: readonly string[], input: { sha256: string }): Promise<ActionResult<{ documentNos: string[] }>> {
  const parsed = hashSchema.safeParse(input);
  if (!parsed.success) return { ok: true, data: { documentNos: [] } };
  return runAction(async () => ({ documentNos: await findAttachmentHashUses(parsed.data.sha256, permissionKeys) }));
}

export async function findPurchaseNotaDuplicatesAction(input: { sha256: string }): Promise<ActionResult<{ documentNos: string[] }>> {
  const session = await requireAllPermissions(NOTA_KEYS);
  return findDuplicates(session.permissionKeys, input);
}

export async function findLegacyPurchaseDuplicatesAction(input: { sha256: string }): Promise<ActionResult<{ documentNos: string[] }>> {
  const session = await requireAllPermissions(LEGACY_KEYS);
  return findDuplicates(session.permissionKeys, input);
}
