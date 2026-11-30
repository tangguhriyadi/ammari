"use server";

import { z } from "zod";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { ATTACHMENT_MESSAGES, normalizeAttachmentDescription } from "@/lib/attachments/rules";
import { fieldErrorsOf, firstIssue, paymentFields, paymentFieldsSchema, text, uploadedFile } from "@/lib/supplier-payments/form-input";
import { PAYMENT_MESSAGES } from "@/lib/supplier-payments/payment-records";
import { precheckPurchasePayment, recordPurchasePayment } from "@/lib/supplier-payments/purchase-payments";
import { processPrivateUpload } from "@/lib/supplier-payments/proof-processing";
import type { PaymentStatus } from "@/lib/supplier-payments/status";
import { storePrivateUpload } from "@/lib/supplier-payments/store-upload";

// Supplier payments on a purchase document (docs/plans/purchase-payments.md §7, §8, session S3):
// supplier_payments.manage + finance.view_profit, re-checked on every call. Voiding, the
// duplicate-proof lookup and "Tambah lampiran" are target-independent
// (components/supplier-payments/actions.ts). The PO's notas are in attachment-actions.ts.

const PAYMENT_KEYS = ["supplier_payments.manage", "finance.view_profit"] as const;
// /suppliers shows no payment data until S5 (supplier utang).
const PAYMENT_SECTIONS = ["/purchases"] as const;

const recordSchema = paymentFieldsSchema.extend({
  purchaseId: z.string().uuid(PAYMENT_MESSAGES.purchaseNotFound),
  /** Attachment #1's description (3-200 characters, checked by normalizeAttachmentDescription). */
  description: z.string(),
});

/** "Catat pembayaran" (§8): validate, read-only pre-check, process + store the proof, then ONE
 * transaction for the file row, the payment row, its attachment #1 and the audit entries. The form
 * sends further files afterwards, one at a time, with addSupplierPaymentAttachmentAction
 * (books-from-october.md §6.1). */
export async function recordPurchasePaymentAction(formData: FormData): Promise<ActionResult<{ paymentId: string; paymentNo: string; status: PaymentStatus }>> {
  const session = await requireAllPermissions(PAYMENT_KEYS);
  const parsed = recordSchema.safeParse({ purchaseId: text(formData, "purchaseId"), description: text(formData, "description") ?? "", ...paymentFields(formData) });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error), fieldErrors: fieldErrorsOf(parsed.error) };
  const upload = uploadedFile(formData, "proof", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { proof: upload.error } };

  const { description: rawDescription, ...fields } = parsed.data;
  const input = { ...fields, note: fields.note || null };
  return runAction(async () => {
    await precheckPurchasePayment(input);
    const description = normalizeAttachmentDescription(rawDescription);
    const processed = await processPrivateUpload(Buffer.from(await upload.file.arrayBuffer()), upload.file.name);
    const stored = await storePrivateUpload(processed, "payment_proof");
    const { payment, summary } = await recordPurchasePayment(input, stored, session.staffUser.id, undefined, description);
    revalidateAdmin(...PAYMENT_SECTIONS);
    return { paymentId: payment.id, paymentNo: payment.paymentNo, status: summary.status };
  });
}
