import "server-only";
import { eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  accessoryMovements,
  businessExpenses,
  fabricStockMovements,
  journalEntries,
  privateFiles,
  purchaseAttachments,
  purchases,
  recordAttachments,
  supplierPayments,
  type PrivateFileContentType,
  type PrivateFilePurpose,
  type RecordAttachmentTargetType,
} from "@ammari/db/schema";
import type { PermissionKey } from "@ammari/db/rbac";
import type { Database } from "@/lib/db";

// Lookups and keys for private files (docs/plans/purchase-payments.md §5). The row is inserted
// only inside the payment/attachment transaction (§5.7), never here.

/** Every key a viewer must hold, per purpose (plan §7), checked on every request. */
export const PRIVATE_FILE_VIEW_PERMISSIONS: Record<PrivateFilePurpose, readonly PermissionKey[]> = {
  payment_proof: ["supplier_payments.manage", "finance.view_profit"],
  purchase_invoice: ["inventory.view", "finance.view_profit"],
  // docs/plans/growth.md §5: the same keys that record and void an expense.
  expense_proof: ["ads_expenses.manage", "finance.view_profit"],
  // docs/plans/accounting.md §5, §7 (Session 4): a manual/opening journal's attachment is part of
  // the books, read with accounting.view (never finance.view_profit, which gates the management
  // figures: plan §7).
  journal_attachment: ["accounting.view"],
  // books-from-october.md §8 (S7): a legacy purchase's nota or proof, viewed like a PO nota.
  legacy_purchase_proof: ["inventory.view", "finance.view_profit"],
};

/** Every purpose's keys include one of these, so a session holding neither is refused before the
 * database is touched (the per-purpose check above is the real gate). */
export const PRIVATE_FILE_ANY_VIEW_PERMISSIONS: readonly PermissionKey[] = ["finance.view_profit", "accounting.view"];

const JAKARTA_YEAR_MONTH = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" });

/** `{prefix}{purpose}/{yyyy}/{mm}/{id}.{ext}` (plan §4.1), year/month in Asia/Jakarta. The id is
 * the private_files row's own (fresh) uuid, so a key is never reused. */
export function buildPrivateFileKey(input: {
  prefix: string;
  purpose: PrivateFilePurpose;
  id: string;
  extension: "jpg" | "pdf";
  now?: Date;
}): string {
  const parts = JAKARTA_YEAR_MONTH.formatToParts(input.now ?? new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  return `${input.prefix}${input.purpose}/${year}/${month}/${input.id}.${input.extension}`;
}

export interface ServablePrivateFile {
  id: string;
  purpose: PrivateFilePurpose;
  storageKey: string;
  contentType: PrivateFileContentType;
  byteSize: number;
  sha256: string;
  /** The name the browser gets: `<record no>-lampiran-<n>.<ext>` for an attachment (S7); for a record not
   * yet carrying its attachment row, `<payment_no>.jpg`, `<purchase_no>-nota.pdf` or `<expense_no>.jpg`. */
  downloadName: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeDownloadName(stem: string, extension: string): string {
  const cleaned = stem.replace(/[^A-Za-z0-9._-]/g, "");
  return `${cleaned === "" ? "file" : cleaned}.${extension}`;
}

/** The 1-based position of an attachment among its record's attachments (voided ones included), in the
 * order they were added: the `<n>` of `<record no>-lampiran-<n>`. */
const ATTACHMENT_ORDINAL = sql<number>`(
  select count(*)::int from record_attachments other
  where other.target_type = ${recordAttachments.targetType}
    and coalesce(other.business_expense_id, other.supplier_payment_id, other.fabric_stock_movement_id, other.accessory_movement_id, other.journal_entry_id, other.purchase_id)
      = coalesce(${recordAttachments.businessExpenseId}, ${recordAttachments.supplierPaymentId}, ${recordAttachments.fabricStockMovementId}, ${recordAttachments.accessoryMovementId}, ${recordAttachments.journalEntryId}, ${recordAttachments.purchaseId})
    and (other.created_at, other.id) <= (${recordAttachments.createdAt}, ${recordAttachments.id})
)`;

const attachedExpense = alias(businessExpenses, "attached_expense");
const attachedPayment = alias(supplierPayments, "attached_payment");
const attachedPurchase = alias(purchases, "attached_purchase");
const attachedJournal = alias(journalEntries, "attached_journal");

/** The record number a file's attachment row names, or null. A legacy purchase has no number: its
 * purchase date stands in. */
function attachmentStem(row: {
  targetType: RecordAttachmentTargetType | null;
  expenseNo: string | null;
  paymentNo: string | null;
  purchaseNo: string | null;
  journalEntryNo: string | null;
  legacyPurchasedAt: string | null;
}): string | null {
  switch (row.targetType) {
    case "business_expense":
      return row.expenseNo;
    case "supplier_payment":
      return row.paymentNo;
    case "purchase":
      return row.purchaseNo;
    case "journal_entry":
      return row.journalEntryNo;
    case "legacy_purchase_fabric":
    case "legacy_purchase_accessory":
      return row.legacyPurchasedAt ? `pembelian-lama-${row.legacyPurchasedAt}` : "pembelian-lama";
    default:
      return null;
  }
}

/** The file, only when a record references it: an attachment row (record_attachments, any target, S7)
 * or, for a record written in a transaction that has not committed its attachment row yet, one of the
 * single-file columns (a payment's or expense's proof_file_id, a purchase_attachments nota, a journal's
 * attachment_file_id). An orphan row or object is never served. Voided records and voided attachments
 * still count: they stay in the history with their files. `null` for a malformed id, an unknown id, or
 * an orphan. Which permissions apply is decided by the file's own purpose (PRIVATE_FILE_VIEW_PERMISSIONS),
 * which the composite FKs pin to the target. */
export async function findServablePrivateFile(db: Database, fileId: string): Promise<ServablePrivateFile | null> {
  if (!UUID_PATTERN.test(fileId)) return null;
  const [row] = await db
    .select({
      id: privateFiles.id,
      purpose: privateFiles.purpose,
      storageKey: privateFiles.storageKey,
      contentType: privateFiles.contentType,
      byteSize: privateFiles.byteSize,
      sha256: privateFiles.sha256,
      attachmentTargetType: recordAttachments.targetType,
      attachmentOrdinal: ATTACHMENT_ORDINAL,
      attachedExpenseNo: attachedExpense.expenseNo,
      attachedPaymentNo: attachedPayment.paymentNo,
      attachedPurchaseNo: attachedPurchase.purchaseNo,
      attachedJournalEntryNo: attachedJournal.entryNo,
      legacyPurchasedAt: sql<string | null>`coalesce(${fabricStockMovements.purchasedAt}, ${accessoryMovements.purchasedAt})::text`,
      paymentNo: supplierPayments.paymentNo,
      purchaseNo: purchases.purchaseNo,
      expenseNo: businessExpenses.expenseNo,
      journalEntryNo: journalEntries.entryNo,
    })
    .from(privateFiles)
    .leftJoin(recordAttachments, eq(recordAttachments.fileId, privateFiles.id))
    .leftJoin(attachedExpense, eq(attachedExpense.id, recordAttachments.businessExpenseId))
    .leftJoin(attachedPayment, eq(attachedPayment.id, recordAttachments.supplierPaymentId))
    .leftJoin(attachedPurchase, eq(attachedPurchase.id, recordAttachments.purchaseId))
    .leftJoin(attachedJournal, eq(attachedJournal.id, recordAttachments.journalEntryId))
    .leftJoin(fabricStockMovements, eq(fabricStockMovements.id, recordAttachments.fabricStockMovementId))
    .leftJoin(accessoryMovements, eq(accessoryMovements.id, recordAttachments.accessoryMovementId))
    .leftJoin(supplierPayments, eq(supplierPayments.proofFileId, privateFiles.id))
    .leftJoin(purchaseAttachments, eq(purchaseAttachments.fileId, privateFiles.id))
    .leftJoin(purchases, eq(purchases.id, purchaseAttachments.purchaseId))
    .leftJoin(businessExpenses, eq(businessExpenses.proofFileId, privateFiles.id))
    .leftJoin(journalEntries, eq(journalEntries.attachmentFileId, privateFiles.id))
    .where(eq(privateFiles.id, fileId.toLowerCase()))
    .limit(1);
  if (!row) return null;

  const extension = row.contentType === "application/pdf" ? "pdf" : "jpg";
  const stem = attachmentStem({
    targetType: row.attachmentTargetType,
    expenseNo: row.attachedExpenseNo,
    paymentNo: row.attachedPaymentNo,
    purchaseNo: row.attachedPurchaseNo,
    journalEntryNo: row.attachedJournalEntryNo,
    legacyPurchasedAt: row.legacyPurchasedAt,
  });
  let downloadName: string;
  if (stem !== null) downloadName = safeDownloadName(`${stem}-lampiran-${row.attachmentOrdinal}`, extension);
  else if (row.purpose === "payment_proof" && row.paymentNo) downloadName = safeDownloadName(row.paymentNo, extension);
  else if (row.purpose === "purchase_invoice" && row.purchaseNo) downloadName = safeDownloadName(`${row.purchaseNo}-nota`, extension);
  else if (row.purpose === "expense_proof" && row.expenseNo) downloadName = safeDownloadName(row.expenseNo, extension);
  else if (row.purpose === "journal_attachment" && row.journalEntryNo) downloadName = safeDownloadName(`${row.journalEntryNo}-lampiran`, extension);
  else return null;

  return {
    id: row.id,
    purpose: row.purpose,
    storageKey: row.storageKey,
    contentType: row.contentType,
    byteSize: row.byteSize,
    sha256: row.sha256,
    downloadName,
  };
}
