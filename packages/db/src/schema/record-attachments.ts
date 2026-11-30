import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { journalEntries } from "./accounting";
import { accessoryMovements, fabricStockMovements, purchases } from "./catalog";
import { checkIn, createdAtOnly } from "./columns";
import {
  RECORD_ATTACHMENT_DESCRIPTION_MAX,
  RECORD_ATTACHMENT_DESCRIPTION_MIN,
  RECORD_ATTACHMENT_FILE_PURPOSES,
  RECORD_ATTACHMENT_TARGET_TYPES,
  RECORD_ATTACHMENT_VOID_REASON_MAX,
  type PrivateFilePurpose,
  type RecordAttachmentTargetType,
} from "./constants";
import { businessExpenses } from "./expenses";
import { staffUsers } from "./rbac";
import { privateFiles, supplierPayments } from "./supplier-payments";

// ---------- Attachments with descriptions — migration 0069 ----------
// docs/plans/books-from-october.md §3.4, §6 (owner decisions B7-B11, Q-11, Q-15). One append-only table for
// the files of every money-out record (1-10 active each) and of a purchase document's notas (0-10). Each
// row has a description (3-200 characters after trimming); it is never deleted, only voided once with a
// reason, and its description may be edited while it is not voided. Hand-authored triggers in 0069:
//   record_attachments_guard_mutation   DELETE refused; UPDATE only the description pair (not voided) or the
//                                       void triple, once;
//   record_attachments_guard_count      locks the parent row FOR UPDATE, then refuses an 11th active
//                                       attachment and the void of the last active one (a purchase may go
//                                       to 0), a journal that is not manual/opening, a movement that is not
//                                       a legacy purchase;
//   record_attachments_ensure_first     (deferred, on business_expenses, supplier_payments, journal_entries)
//                                       a record whose proof_file_id / attachment_file_id has no row gets
//                                       one ("Bukti bayar") at commit: the previous release's inserts;
//   purchase_attachments mirror         both ways, so the previous release (which still reads and writes
//                                       purchase_attachments) and this one see the same notas.
// The old single-file columns stay: proof_file_id is attachment #1's file (written by every release), and
// journal_entries.attachment_file_id is the first file of a journal posted with one.
export const recordAttachments = pgTable(
  "record_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetType: text("target_type").$type<RecordAttachmentTargetType>().notNull(),
    businessExpenseId: uuid("business_expense_id").references(() => businessExpenses.id, { onDelete: "restrict", onUpdate: "restrict" }),
    supplierPaymentId: uuid("supplier_payment_id").references(() => supplierPayments.id, { onDelete: "restrict", onUpdate: "restrict" }),
    fabricStockMovementId: uuid("fabric_stock_movement_id").references(() => fabricStockMovements.id, { onDelete: "restrict", onUpdate: "restrict" }),
    accessoryMovementId: uuid("accessory_movement_id").references(() => accessoryMovements.id, { onDelete: "restrict", onUpdate: "restrict" }),
    journalEntryId: uuid("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict", onUpdate: "restrict" }),
    purchaseId: uuid("purchase_id").references(() => purchases.id, { onDelete: "restrict", onUpdate: "restrict" }),
    // Unique: one stored file belongs to exactly one attachment (and so to one record).
    fileId: uuid("file_id").notNull().unique(),
    // Pinned per target by record_attachments_file_purpose_check; the composite FK makes it the file's own.
    filePurpose: text("file_purpose").$type<PrivateFilePurpose>().notNull(),
    description: text("description").notNull(),
    createdByStaffUserId: uuid("created_by_staff_user_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "restrict" }),
    descriptionUpdatedAt: timestamp("description_updated_at", { withTimezone: true, mode: "date" }),
    descriptionUpdatedByStaffUserId: uuid("description_updated_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "date" }),
    voidedByStaffUserId: uuid("voided_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    voidReason: text("void_reason"),
    // The backfill copies the record's (or the nota's) own created_at (B10).
    ...createdAtOnly(),
  },
  (table) => [
    index("record_attachments_business_expense_id_created_at_idx").on(table.businessExpenseId, table.createdAt).where(sql`${table.businessExpenseId} is not null`),
    index("record_attachments_supplier_payment_id_created_at_idx").on(table.supplierPaymentId, table.createdAt).where(sql`${table.supplierPaymentId} is not null`),
    index("record_attachments_fabric_stock_movement_id_created_at_idx").on(table.fabricStockMovementId, table.createdAt).where(sql`${table.fabricStockMovementId} is not null`),
    index("record_attachments_accessory_movement_id_created_at_idx").on(table.accessoryMovementId, table.createdAt).where(sql`${table.accessoryMovementId} is not null`),
    index("record_attachments_journal_entry_id_created_at_idx").on(table.journalEntryId, table.createdAt).where(sql`${table.journalEntryId} is not null`),
    index("record_attachments_purchase_id_created_at_idx").on(table.purchaseId, table.createdAt).where(sql`${table.purchaseId} is not null`),
    index("record_attachments_created_by_staff_user_id_idx").on(table.createdByStaffUserId),
    index("record_attachments_description_updated_by_staff_user_id_idx").on(table.descriptionUpdatedByStaffUserId),
    index("record_attachments_voided_by_staff_user_id_idx").on(table.voidedByStaffUserId),
    foreignKey({
      columns: [table.fileId, table.filePurpose],
      foreignColumns: [privateFiles.id, privateFiles.purpose],
      name: "record_attachments_file_fk",
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    check("record_attachments_target_type_check", checkIn(table.targetType, RECORD_ATTACHMENT_TARGET_TYPES)),
    // Exactly one target, the one target_type names.
    check(
      "record_attachments_exactly_one_target_check",
      sql`num_nonnulls(${table.businessExpenseId}, ${table.supplierPaymentId}, ${table.fabricStockMovementId}, ${table.accessoryMovementId}, ${table.journalEntryId}, ${table.purchaseId}) = 1
        and (${table.targetType} = 'business_expense') = (${table.businessExpenseId} is not null)
        and (${table.targetType} = 'supplier_payment') = (${table.supplierPaymentId} is not null)
        and (${table.targetType} = 'legacy_purchase_fabric') = (${table.fabricStockMovementId} is not null)
        and (${table.targetType} = 'legacy_purchase_accessory') = (${table.accessoryMovementId} is not null)
        and (${table.targetType} = 'journal_entry') = (${table.journalEntryId} is not null)
        and (${table.targetType} = 'purchase') = (${table.purchaseId} is not null)`,
    ),
    check(
      "record_attachments_file_purpose_check",
      sql.raw(
        `${Object.entries(RECORD_ATTACHMENT_FILE_PURPOSES)
          .map(([target, purpose]) => `("record_attachments"."target_type" = '${target}' and "record_attachments"."file_purpose" = '${purpose}')`)
          .join(" or ")}`,
      ),
    ),
    // Stored trimmed; 3-200 characters (B9).
    check(
      "record_attachments_description_check",
      sql`${table.description} = btrim(${table.description}) and char_length(${table.description}) between ${sql.raw(String(RECORD_ATTACHMENT_DESCRIPTION_MIN))} and ${sql.raw(String(RECORD_ATTACHMENT_DESCRIPTION_MAX))}`,
    ),
    check(
      "record_attachments_description_updated_pair_check",
      sql`(${table.descriptionUpdatedAt} is null) = (${table.descriptionUpdatedByStaffUserId} is null)`,
    ),
    // All three void columns or none (0038 idiom); a reason is never blank and at most 500 characters. The
    // app asks for 3-500; the DB only refuses blank, so a mirrored purchase_attachments void (whose reason
    // only had to be non-blank) is never refused.
    check(
      "record_attachments_voided_triple_check",
      sql`num_nonnulls(${table.voidedAt}, ${table.voidedByStaffUserId}, ${table.voidReason}) in (0, 3)
        and (${table.voidReason} is null or (btrim(${table.voidReason}) <> '' and char_length(${table.voidReason}) <= ${sql.raw(String(RECORD_ATTACHMENT_VOID_REASON_MAX))}))`,
    ),
  ],
);
