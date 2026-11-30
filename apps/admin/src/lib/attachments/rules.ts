import {
  RECORD_ATTACHMENT_DESCRIPTION_MAX,
  RECORD_ATTACHMENT_DESCRIPTION_MIN,
  RECORD_ATTACHMENT_FILE_PURPOSES,
  RECORD_ATTACHMENT_MAX_ACTIVE,
  RECORD_ATTACHMENT_VOID_REASON_MAX,
  RECORD_ATTACHMENT_VOID_REASON_MIN,
  type RecordAttachmentTargetType,
} from "@ammari/db/schema";
import type { PermissionKey } from "@ammari/db/rbac";
import { FieldError } from "@/lib/errors";

// Attachments with descriptions: the pure rules (docs/plans/books-from-october.md §6.2, §8; session S7).
// The database (migration 0069) is the backstop for every one of them; these give the form its
// Indonesian message first. No em dash in user-facing text.

export const ATTACHMENT_MESSAGES = {
  required: "Lampiran wajib diisi, minimal 1 file.",
  tooMany: `Maksimal ${RECORD_ATTACHMENT_MAX_ACTIVE} lampiran per catatan.`,
  description: `Keterangan lampiran ${RECORD_ATTACHMENT_DESCRIPTION_MIN} sampai ${RECORD_ATTACHMENT_DESCRIPTION_MAX} karakter.`,
  reasonRequired: "Alasan pembatalan wajib diisi.",
  reasonLength: `Alasan pembatalan ${RECORD_ATTACHMENT_VOID_REASON_MIN} sampai ${RECORD_ATTACHMENT_VOID_REASON_MAX} karakter.`,
  lastActive: "Lampiran terakhir tidak bisa dibatalkan. Tambahkan lampiran pengganti dulu.",
  notFound: "Lampiran tidak ditemukan.",
  recordNotFound: "Catatan tidak ditemukan.",
  alreadyVoided: "Lampiran ini sudah dibatalkan.",
  targetNotAllowed: "Catatan ini tidak bisa diberi lampiran.",
} as const;

/** Attachment #1 of a record created through a form that has no description field yet (S8/S9 add one),
 * and of every proof 0069 backfilled (B10). Editable later. */
export const DEFAULT_PROOF_DESCRIPTION = "Bukti bayar";
/** The 1 Oct in-kind contribution's file (opening-balance.ts) until S9's uploader asks for a description. */
export const DEFAULT_CONTRIBUTION_DESCRIPTION = "Bukti setoran modal barang";
/** A manual journal's single optional file until S9's uploader asks for a description. */
export const DEFAULT_JOURNAL_DESCRIPTION = "Lampiran jurnal";

export type AttachmentTarget =
  | { type: "business_expense"; id: string }
  | { type: "supplier_payment"; id: string }
  | { type: "legacy_purchase_fabric"; id: string }
  | { type: "legacy_purchase_accessory"; id: string }
  | { type: "journal_entry"; id: string }
  | { type: "purchase"; id: string };

/** The private_files purpose a target's files are stored under (record_attachments_file_purpose_check). */
export function attachmentFilePurpose(type: RecordAttachmentTargetType) {
  return RECORD_ATTACHMENT_FILE_PURPOSES[type];
}

/** Every key a staff member must hold to add, describe or void an attachment of this target (§8): the
 * key that records the record; a PO's notas the key that attaches them today; a manual journal
 * accounting.manage. Checked by the caller (the server action) on every call. */
export const ATTACHMENT_MANAGE_PERMISSIONS: Record<RecordAttachmentTargetType, readonly PermissionKey[]> = {
  business_expense: ["ads_expenses.manage", "finance.view_profit"],
  supplier_payment: ["supplier_payments.manage", "finance.view_profit"],
  legacy_purchase_fabric: ["supplier_payments.manage", "inventory.view", "finance.view_profit"],
  legacy_purchase_accessory: ["supplier_payments.manage", "inventory.view", "finance.view_profit"],
  journal_entry: ["accounting.view", "accounting.manage"],
  purchase: ["inventory.manage", "finance.view_profit"],
};

/** Money-out records keep at least one active attachment; a purchase's notas may go to 0 (Q-15). */
export function keepsOneAttachment(type: RecordAttachmentTargetType): boolean {
  return type !== "purchase";
}

/** Trimmed, 3-200 characters (B9). */
export function normalizeAttachmentDescription(description: string, field = "description"): string {
  const trimmed = description.trim();
  if (trimmed.length < RECORD_ATTACHMENT_DESCRIPTION_MIN || trimmed.length > RECORD_ATTACHMENT_DESCRIPTION_MAX) {
    throw new FieldError(field, ATTACHMENT_MESSAGES.description);
  }
  return trimmed;
}

/** Trimmed, 3-500 characters. */
export function normalizeAttachmentVoidReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed === "") throw new FieldError("reason", ATTACHMENT_MESSAGES.reasonRequired);
  if (trimmed.length < RECORD_ATTACHMENT_VOID_REASON_MIN || trimmed.length > RECORD_ATTACHMENT_VOID_REASON_MAX) {
    throw new FieldError("reason", ATTACHMENT_MESSAGES.reasonLength);
  }
  return trimmed;
}

/** How many files a create form may carry: 1-10 for a money-out record, 0-10 for a purchase's notas. */
export function assertAttachmentCount(type: RecordAttachmentTargetType, count: number, field = "attachments"): void {
  if (count > RECORD_ATTACHMENT_MAX_ACTIVE) throw new FieldError(field, ATTACHMENT_MESSAGES.tooMany);
  if (count < 1 && keepsOneAttachment(type)) throw new FieldError(field, ATTACHMENT_MESSAGES.required);
}
