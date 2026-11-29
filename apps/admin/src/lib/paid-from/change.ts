import "server-only";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import {
  accessoryMovements,
  businessExpenses,
  fabricStockMovements,
  legacyPurchaseFunding,
  supplierPayments,
  type PaidFromSource,
} from "@ammari/db/schema";
import { ActionError, FieldError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database, type Tx } from "@/lib/db";
import { mapPaidFromWriteError } from "./db-errors";
import { PAID_FROM_MESSAGES, paidFromProblem } from "./rules";

// "Ubah" / "Pilih" on a saved record's "Dibayar dari" (docs/plans/books-from-october.md §7.1).
// Callers check the permission of §8 first.
//
// What may change is decided by migration 0067's triggers, atomically: a first choice (NULL → value)
// at any time; any other change only while the record is not voided and its month is open (the
// trigger reads the month under the close's advisory lock, so a change and a close serialise). Each
// write locks the record row FOR UPDATE first, so the audit entry's `before` is what was really
// there, and runs at READ COMMITTED (the default), which the trigger requires.
//
// Choosing the value 0067's backfill already set stamps the staff member on it ("Default, belum
// diperiksa" → checked). Choosing what a person already chose writes nothing.

export type LegacyPurchaseKind = "fabric" | "accessory";

interface Current {
  paidFrom: PaidFromSource | null;
  setByStaffUserId: string | null;
}

/** Nothing to write: the same value, already confirmed by a person. */
function unchanged(current: Current, next: PaidFromSource): boolean {
  return current.paidFrom === next && current.setByStaffUserId !== null;
}

function auditState(current: Current) {
  return { paidFrom: current.paidFrom, paidFromSetByStaffUserId: current.setByStaffUserId };
}

function assertAllowed(paidFrom: PaidFromSource, date: string, method: Parameters<typeof paidFromProblem>[2]): void {
  const problem = paidFromProblem(paidFrom, date, method);
  if (problem) throw new FieldError("paidFrom", problem);
}

export async function changeExpensePaidFrom(id: string, paidFrom: PaidFromSource, actorStaffUserId: string, db: Database = defaultDb): Promise<{ changed: boolean }> {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.select().from(businessExpenses).where(eq(businessExpenses.id, id)).for("update");
      if (!row) throw new ActionError(PAID_FROM_MESSAGES.notFound);
      const current: Current = { paidFrom: row.paidFrom, setByStaffUserId: row.paidFromSetByStaffUserId };
      if (unchanged(current, paidFrom)) return { changed: false };
      assertAllowed(paidFrom, row.expenseDate, row.method);
      const [updated] = await tx
        .update(businessExpenses)
        .set({ paidFrom, paidFromSetAt: new Date(), paidFromSetByStaffUserId: actorStaffUserId })
        // A voided record only gets its first choice (the trigger refuses the rest too).
        .where(and(eq(businessExpenses.id, id), or(isNull(businessExpenses.voidedAt), isNull(businessExpenses.paidFrom))))
        .returning({ id: businessExpenses.id });
      if (!updated) throw new ActionError(PAID_FROM_MESSAGES.voided);
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "update_paid_from",
        entityType: "business_expense",
        entityId: id,
        before: auditState(current),
        after: { expenseNo: row.expenseNo, ...auditState({ paidFrom, setByStaffUserId: actorStaffUserId }) },
      });
      return { changed: true };
    });
  } catch (error) {
    mapPaidFromWriteError(error);
  }
}

export async function changeSupplierPaymentPaidFrom(id: string, paidFrom: PaidFromSource, actorStaffUserId: string, db: Database = defaultDb): Promise<{ changed: boolean }> {
  try {
    return await db.transaction(async (tx) => {
      // The payment row only: the parent's balance does not depend on where the money came from.
      const [row] = await tx.select().from(supplierPayments).where(eq(supplierPayments.id, id)).for("update");
      if (!row) throw new ActionError(PAID_FROM_MESSAGES.notFound);
      const current: Current = { paidFrom: row.paidFrom, setByStaffUserId: row.paidFromSetByStaffUserId };
      if (unchanged(current, paidFrom)) return { changed: false };
      assertAllowed(paidFrom, row.paidAt, row.method);
      const [updated] = await tx
        .update(supplierPayments)
        .set({ paidFrom, paidFromSetAt: new Date(), paidFromSetByStaffUserId: actorStaffUserId })
        .where(and(eq(supplierPayments.id, id), or(isNull(supplierPayments.voidedAt), isNull(supplierPayments.paidFrom))))
        .returning({ id: supplierPayments.id });
      if (!updated) throw new ActionError(PAID_FROM_MESSAGES.voided);
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "update_paid_from",
        entityType: "supplier_payment",
        entityId: id,
        before: auditState(current),
        after: { paymentNo: row.paymentNo, ...auditState({ paidFrom, setByStaffUserId: actorStaffUserId }) },
      });
      return { changed: true };
    });
  } catch (error) {
    mapPaidFromWriteError(error);
  }
}

/** A legacy purchase row, locked FOR UPDATE: two staff choosing at once, or a void, run one after
 * the other. A row written by a goods receipt (or any non-purchase) is not a legacy purchase. */
async function lockLegacyPurchase(tx: Tx, kind: LegacyPurchaseKind, movementId: string) {
  const table = kind === "fabric" ? fabricStockMovements : accessoryMovements;
  const [row] = await tx
    .select({ purchasedAt: table.purchasedAt, voidedAt: table.voidedAt })
    .from(table)
    .where(and(eq(table.id, movementId), eq(table.type, "purchase"), ne(table.refType, "goods_receipt")))
    .for("update");
  return row?.purchasedAt ? { purchasedAt: row.purchasedAt, voidedAt: row.voidedAt } : null;
}

export async function setLegacyPurchasePaidFrom(
  kind: LegacyPurchaseKind,
  movementId: string,
  paidFrom: PaidFromSource,
  actorStaffUserId: string,
  db: Database = defaultDb,
): Promise<{ changed: boolean }> {
  const targetColumn = kind === "fabric" ? legacyPurchaseFunding.fabricStockMovementId : legacyPurchaseFunding.accessoryMovementId;
  try {
    return await db.transaction(async (tx) => {
      const movement = await lockLegacyPurchase(tx, kind, movementId);
      if (!movement) throw new ActionError(PAID_FROM_MESSAGES.notFound);
      const [existing] = await tx.select().from(legacyPurchaseFunding).where(eq(targetColumn, movementId));
      const current: Current = { paidFrom: existing?.paidFrom ?? null, setByStaffUserId: existing?.setByStaffUserId ?? null };
      if (unchanged(current, paidFrom)) return { changed: false };
      // A legacy purchase records no payment method, so only the date floor applies.
      assertAllowed(paidFrom, movement.purchasedAt, "transfer");
      const values = { paidFrom, setAt: new Date(), setByStaffUserId: actorStaffUserId };
      if (existing) {
        if (movement.voidedAt !== null) throw new ActionError(PAID_FROM_MESSAGES.voided);
        await tx.update(legacyPurchaseFunding).set(values).where(eq(legacyPurchaseFunding.id, existing.id));
      } else {
        // The movement lock above serialises two first choices; the unique target is the backstop.
        await tx.insert(legacyPurchaseFunding).values({
          fabricStockMovementId: kind === "fabric" ? movementId : null,
          accessoryMovementId: kind === "accessory" ? movementId : null,
          ...values,
        });
      }
      const entry = { actorStaffUserId, entityId: movementId, before: auditState(current), after: auditState({ paidFrom, setByStaffUserId: actorStaffUserId }) };
      // Two literal writes: the activity-log catalog test reads each entity type statically.
      if (kind === "fabric") await writeAuditLog(tx, { ...entry, action: "update_paid_from", entityType: "fabric_stock_movement" });
      else await writeAuditLog(tx, { ...entry, action: "update_paid_from", entityType: "accessory_movement" });
      return { changed: true };
    });
  } catch (error) {
    mapPaidFromWriteError(error);
  }
}
