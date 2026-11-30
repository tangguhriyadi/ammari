import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { isPostgresConstraintViolation } from "@ammari/commerce/errors";
import { accessoryMovements, businessExpenses, fabricStockMovements, journalEntries, privateFiles, purchases, recordAttachments, supplierPayments } from "@ammari/db/schema";
import { ActionError, FieldError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database, type Tx } from "@/lib/db";
import { privateFileValues } from "@/lib/supplier-payments/private-file-values";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import {
  ATTACHMENT_MESSAGES,
  attachmentFilePurpose,
  normalizeAttachmentDescription,
  normalizeAttachmentVoidReason,
  type AttachmentTarget,
} from "./rules";

// Attachments with descriptions: the write paths (docs/plans/books-from-october.md §6.1; session S7).
// Callers (server actions, S8/S9) check ATTACHMENT_MANAGE_PERMISSIONS for the target first. Like every
// private upload, the file is processed and stored BEFORE the transaction (store-upload.ts); its
// private_files row is inserted only here, inside it (purchase-payments.md §5.7). Each write is audited
// as `record_attachment` add / update_description / void, with the target and the description, never the
// file's bytes. The 1-10 rule, the last-active rule and the append-only rules are enforced by
// migration 0069's triggers under the parent row's lock (never a check-then-write here); their refusals
// become the Indonesian messages below. Attachments change no journal, so none of this looks at closed
// months: an attachment is added any time, also to a voided record (B11).

type RecordAttachmentRow = typeof recordAttachments.$inferSelect;

const CHECK_VIOLATION = "23514";

function targetColumns(target: AttachmentTarget) {
  return {
    targetType: target.type,
    businessExpenseId: target.type === "business_expense" ? target.id : null,
    supplierPaymentId: target.type === "supplier_payment" ? target.id : null,
    fabricStockMovementId: target.type === "legacy_purchase_fabric" ? target.id : null,
    accessoryMovementId: target.type === "legacy_purchase_accessory" ? target.id : null,
    journalEntryId: target.type === "journal_entry" ? target.id : null,
    purchaseId: target.type === "purchase" ? target.id : null,
  };
}

/** Locks the attachment's record FOR UPDATE: the same lock (and so the same order, record before
 * attachment) as 0069's count trigger and the purchase write paths (lockPurchaseForUpdate), so a void
 * here and a mirrored void from purchase_attachments wait for each other instead of deadlocking. */
async function lockAttachmentRecord(tx: Tx, row: RecordAttachmentRow): Promise<void> {
  const target = attachmentTargetOf(row);
  switch (target.type) {
    case "business_expense":
      await tx.select({ id: businessExpenses.id }).from(businessExpenses).where(eq(businessExpenses.id, target.id)).for("update");
      return;
    case "supplier_payment":
      await tx.select({ id: supplierPayments.id }).from(supplierPayments).where(eq(supplierPayments.id, target.id)).for("update");
      return;
    case "legacy_purchase_fabric":
      await tx.select({ id: fabricStockMovements.id }).from(fabricStockMovements).where(eq(fabricStockMovements.id, target.id)).for("update");
      return;
    case "legacy_purchase_accessory":
      await tx.select({ id: accessoryMovements.id }).from(accessoryMovements).where(eq(accessoryMovements.id, target.id)).for("update");
      return;
    case "journal_entry":
      await tx.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.id, target.id)).for("update");
      return;
    case "purchase":
      await tx.select({ id: purchases.id }).from(purchases).where(eq(purchases.id, target.id)).for("update");
      return;
  }
}

/** The record an attachment row belongs to (its target never changes). S8/S9's actions check
 * ATTACHMENT_MANAGE_PERMISSIONS[target.type] from THIS, read by the attachment id, never from a
 * client-supplied type. */
export function attachmentTargetOf(row: RecordAttachmentRow): AttachmentTarget {
  const id =
    row.businessExpenseId ?? row.supplierPaymentId ?? row.fabricStockMovementId ?? row.accessoryMovementId ?? row.journalEntryId ?? row.purchaseId;
  if (id === null) throw new Error(`record attachment ${row.id} has no target`);
  return { type: row.targetType, id } as AttachmentTarget;
}

/** The attachment with this id, or null (for an action's permission check before it writes). */
export async function findRecordAttachment(attachmentId: string, db: Database = defaultDb): Promise<RecordAttachmentRow | null> {
  const [row] = await db.select().from(recordAttachments).where(eq(recordAttachments.id, attachmentId)).limit(1);
  return row ?? null;
}

// The six target FKs (as Postgres names them: identifiers are cut at 63 characters).
const TARGET_FKS = [
  "record_attachments_business_expense_id_business_expenses_id_fk",
  "record_attachments_supplier_payment_id_supplier_payments_id_fk",
  "record_attachments_fabric_stock_movement_id_fabric_stock_moveme",
  "record_attachments_accessory_movement_id_accessory_movements_id",
  "record_attachments_journal_entry_id_journal_entries_id_fk",
  "record_attachments_purchase_id_purchases_id_fk",
];

/** 0069's refusals as the form's messages; anything else rethrown unchanged. */
export function mapAttachmentWriteError(error: unknown): never {
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["record_attachments_max"])) throw new FieldError("attachments", ATTACHMENT_MESSAGES.tooMany);
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["record_attachments_last"])) throw new ActionError(ATTACHMENT_MESSAGES.lastActive);
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["record_attachments_target"])) throw new ActionError(ATTACHMENT_MESSAGES.targetNotAllowed);
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["record_attachments_description_check"])) throw new FieldError("description", ATTACHMENT_MESSAGES.description);
  // An unknown (or vanished) record: a target FK. Any other FK (staff, file) is a bug and stays raw.
  if (isPostgresConstraintViolation(error, "23503", TARGET_FKS)) throw new ActionError(ATTACHMENT_MESSAGES.recordNotFound);
  throw error;
}

/** The attachment row for a private_files row already inserted in `tx`, and its audit entry. The create
 * paths (an expense or payment with its attachment #1, the contribution journal) call this inside their
 * own transaction, after the record row. */
export async function insertRecordAttachment(
  tx: Tx,
  input: { target: AttachmentTarget; fileId: string; description: string; actorStaffUserId: string },
): Promise<RecordAttachmentRow> {
  const description = normalizeAttachmentDescription(input.description);
  const [row] = await tx
    .insert(recordAttachments)
    .values({
      ...targetColumns(input.target),
      fileId: input.fileId,
      filePurpose: attachmentFilePurpose(input.target.type),
      description,
      createdByStaffUserId: input.actorStaffUserId,
    })
    .returning();
  if (!row) throw new Error("failed to insert the record attachment");
  await writeAuditLog(tx, {
    actorStaffUserId: input.actorStaffUserId,
    action: "add",
    entityType: "record_attachment",
    entityId: row.id,
    after: { attachment: row },
  });
  return row;
}

/** "Tambah lampiran" (B11): one stored file and its description on an existing record, in one
 * transaction (private_files row, attachment row, audit). Validate the description with
 * normalizeAttachmentDescription BEFORE storing the file, so a refused form leaves no object behind. */
export async function addAttachment(
  target: AttachmentTarget,
  file: StoredPrivateFile,
  description: string,
  actorStaffUserId: string,
  db: Database = defaultDb,
): Promise<RecordAttachmentRow> {
  const purpose = attachmentFilePurpose(target.type);
  if (file.purpose !== purpose) throw new Error(`expected a ${purpose} file for a ${target.type} attachment, got ${file.purpose}`);
  const trimmed = normalizeAttachmentDescription(description);
  try {
    return await db.transaction(async (tx) => {
      const [fileRow] = await tx.insert(privateFiles).values(privateFileValues(file, actorStaffUserId)).returning();
      if (!fileRow) throw new Error("failed to insert private file");
      return insertRecordAttachment(tx, { target, fileId: fileRow.id, description: trimmed, actorStaffUserId });
    });
  } catch (error) {
    if (error instanceof ActionError || error instanceof FieldError) throw error;
    mapAttachmentWriteError(error);
  }
}

/** "Ubah keterangan": while the attachment is not voided (a conditional UPDATE; the trigger is the backstop). */
export async function updateAttachmentDescription(
  attachmentId: string,
  description: string,
  actorStaffUserId: string,
  db: Database = defaultDb,
): Promise<RecordAttachmentRow> {
  const trimmed = normalizeAttachmentDescription(description);
  try {
    return await db.transaction(async (tx) => {
      const [before] = await tx.select().from(recordAttachments).where(eq(recordAttachments.id, attachmentId)).for("update");
      if (!before) throw new ActionError(ATTACHMENT_MESSAGES.notFound);
      if (before.voidedAt !== null) throw new ActionError(ATTACHMENT_MESSAGES.alreadyVoided);
      if (before.description === trimmed) return before;
      const [row] = await tx
        .update(recordAttachments)
        .set({ description: trimmed, descriptionUpdatedAt: new Date(), descriptionUpdatedByStaffUserId: actorStaffUserId })
        .where(and(eq(recordAttachments.id, attachmentId), isNull(recordAttachments.voidedAt)))
        .returning();
      if (!row) throw new ActionError(ATTACHMENT_MESSAGES.alreadyVoided);
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "update_description",
        entityType: "record_attachment",
        entityId: attachmentId,
        before: { attachment: before },
        after: { attachment: row },
      });
      return row;
    });
  } catch (error) {
    if (error instanceof ActionError || error instanceof FieldError) throw error;
    mapAttachmentWriteError(error);
  }
}

/** "Batalkan" with a reason (3-500), once. Never the last active attachment of a money-out record: the
 * trigger counts under the parent row's lock, so two concurrent voids of a record's last two
 * attachments cannot both pass. */
export async function voidAttachment(
  attachmentId: string,
  reason: string,
  actorStaffUserId: string,
  db: Database = defaultDb,
): Promise<RecordAttachmentRow> {
  const trimmed = normalizeAttachmentVoidReason(reason);
  try {
    return await db.transaction(async (tx) => {
      const [target] = await tx.select().from(recordAttachments).where(eq(recordAttachments.id, attachmentId));
      if (!target) throw new ActionError(ATTACHMENT_MESSAGES.notFound);
      // The record first, then the attachment (the target never changes, so the unlocked read names it).
      await lockAttachmentRecord(tx, target);
      const [before] = await tx.select().from(recordAttachments).where(eq(recordAttachments.id, attachmentId)).for("update");
      if (!before) throw new ActionError(ATTACHMENT_MESSAGES.notFound);
      const [row] = await tx
        .update(recordAttachments)
        .set({ voidedAt: new Date(), voidedByStaffUserId: actorStaffUserId, voidReason: trimmed })
        .where(and(eq(recordAttachments.id, attachmentId), isNull(recordAttachments.voidedAt)))
        .returning();
      if (!row) throw new ActionError(ATTACHMENT_MESSAGES.alreadyVoided);
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "void",
        entityType: "record_attachment",
        entityId: attachmentId,
        before: { attachment: before },
        after: { attachment: row },
      });
      return row;
    });
  } catch (error) {
    if (error instanceof ActionError || error instanceof FieldError) throw error;
    mapAttachmentWriteError(error);
  }
}
