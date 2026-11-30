import "server-only";
import { asc, eq, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { privateFiles, recordAttachments, staffUsers } from "@ammari/db/schema";
import { defaultDb, type Database } from "@/lib/db";
import type { PrivateFileRef } from "@/lib/supplier-payments/payment-records";
import type { AttachmentTarget } from "./rules";

// What the detail views read (docs/plans/books-from-october.md §7.2, session S8). The caller (the
// page) has already checked the record's own permission keys.

export interface RecordAttachmentView {
  id: string;
  /** 1-based, in the order added, voided ones included: the `<n>` of the download name
   * (`<record no>-lampiran-<n>`, private-files.ts). */
  number: number;
  description: string;
  file: PrivateFileRef;
  byteSize: number;
  createdAt: Date;
  createdByName: string | null;
  voidedAt: Date | null;
  voidedByName: string | null;
  voidReason: string | null;
}

const TARGET_COLUMNS = {
  business_expense: recordAttachments.businessExpenseId,
  supplier_payment: recordAttachments.supplierPaymentId,
  legacy_purchase_fabric: recordAttachments.fabricStockMovementId,
  legacy_purchase_accessory: recordAttachments.accessoryMovementId,
  journal_entry: recordAttachments.journalEntryId,
  purchase: recordAttachments.purchaseId,
} as const;

/** One record's attachments, voided ones included (they stay in the history with their files). */
export async function listRecordAttachments(target: AttachmentTarget, db: Database = defaultDb): Promise<RecordAttachmentView[]> {
  const createdBy = alias(staffUsers, "attachment_created_by");
  const voidedBy = alias(staffUsers, "attachment_voided_by");
  const rows = await db
    .select({
      id: recordAttachments.id,
      description: recordAttachments.description,
      fileId: privateFiles.id,
      fileContentType: privateFiles.contentType,
      fileName: privateFiles.originalFilename,
      byteSize: privateFiles.byteSize,
      createdAt: recordAttachments.createdAt,
      createdByName: createdBy.name,
      voidedAt: recordAttachments.voidedAt,
      voidedByName: voidedBy.name,
      voidReason: recordAttachments.voidReason,
    })
    .from(recordAttachments)
    .innerJoin(privateFiles, eq(privateFiles.id, recordAttachments.fileId))
    .leftJoin(createdBy, eq(createdBy.id, recordAttachments.createdByStaffUserId))
    .leftJoin(voidedBy, eq(voidedBy.id, recordAttachments.voidedByStaffUserId))
    .where(eq(TARGET_COLUMNS[target.type], target.id))
    .orderBy(asc(recordAttachments.createdAt), asc(recordAttachments.id));
  return rows.map(({ fileId, fileContentType, fileName, ...row }, index) => ({
    ...row,
    number: index + 1,
    file: { id: fileId, contentType: fileContentType, originalFilename: fileName },
  }));
}

/** A select column: how many active attachments the row's record has (the lists' paperclip count).
 * `idColumn` is the outer query's record id, matched through the target's partial index. */
export function activeAttachmentCount(type: AttachmentTarget["type"], idColumn: SQL): SQL<number> {
  return sql<number>`(select count(*)::int from ${recordAttachments} where ${TARGET_COLUMNS[type]} = ${idColumn} and ${recordAttachments.voidedAt} is null)`;
}
