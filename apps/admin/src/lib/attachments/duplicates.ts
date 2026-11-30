import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  accessoryMovements,
  businessExpenses,
  fabricStockMovements,
  journalEntries,
  privateFiles,
  purchases,
  recordAttachments,
  supplierPayments,
  type PrivateFilePurpose,
} from "@ammari/db/schema";
import type { PermissionKey } from "@ammari/db/rbac";
import { defaultDb, type Database } from "@/lib/db";
import { PRIVATE_FILE_VIEW_PERMISSIONS } from "@/lib/supplier-payments/private-files";

// The soft duplicate-proof warning over every attachment (docs/plans/books-from-october.md §6.1,
// session S8). Advisory only; it never blocks. A record's number is named only to a viewer who may
// open that file (PRIVATE_FILE_VIEW_PERMISSIONS of its purpose).

const MAX_NAMED = 5;

/** The records holding an active attachment uploaded with exactly these bytes: a document number, or
 * "pembelian lama <date>" for a legacy purchase. Voided attachments, voided expenses, payments and
 * legacy purchases, and reversed journals do not count. */
export async function findAttachmentHashUses(
  originalSha256: string,
  permissionKeys: readonly string[],
  db: Database = defaultDb,
): Promise<string[]> {
  if (!/^[0-9a-f]{64}$/.test(originalSha256)) return [];
  const purposes = (Object.entries(PRIVATE_FILE_VIEW_PERMISSIONS) as [PrivateFilePurpose, readonly PermissionKey[]][])
    .filter(([, keys]) => keys.every((key) => permissionKeys.includes(key)))
    .map(([purpose]) => purpose);
  if (purposes.length === 0) return [];

  const label = sql<string | null>`coalesce(
    ${businessExpenses.expenseNo},
    ${supplierPayments.paymentNo},
    ${purchases.purchaseNo},
    ${journalEntries.entryNo},
    'pembelian lama ' || coalesce(${fabricStockMovements.purchasedAt}, ${accessoryMovements.purchasedAt})::text
  )`;
  const rows = await db
    .selectDistinct({ label })
    .from(recordAttachments)
    .innerJoin(privateFiles, eq(privateFiles.id, recordAttachments.fileId))
    .leftJoin(businessExpenses, eq(businessExpenses.id, recordAttachments.businessExpenseId))
    .leftJoin(supplierPayments, eq(supplierPayments.id, recordAttachments.supplierPaymentId))
    .leftJoin(purchases, eq(purchases.id, recordAttachments.purchaseId))
    .leftJoin(journalEntries, eq(journalEntries.id, recordAttachments.journalEntryId))
    .leftJoin(fabricStockMovements, eq(fabricStockMovements.id, recordAttachments.fabricStockMovementId))
    .leftJoin(accessoryMovements, eq(accessoryMovements.id, recordAttachments.accessoryMovementId))
    .where(
      and(
        eq(privateFiles.originalSha256, originalSha256),
        isNull(recordAttachments.voidedAt),
        // A left join that matched nothing leaves these NULL too.
        isNull(businessExpenses.voidedAt),
        isNull(supplierPayments.voidedAt),
        isNull(journalEntries.reversedByEntryId),
        isNull(fabricStockMovements.voidedAt),
        isNull(accessoryMovements.voidedAt),
        inArray(recordAttachments.filePurpose, purposes),
      ),
    )
    .orderBy(asc(label))
    .limit(MAX_NAMED);
  return rows.flatMap((row) => (row.label === null ? [] : [row.label]));
}
