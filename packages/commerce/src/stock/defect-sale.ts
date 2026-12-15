import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  defectMovements,
  orderItems,
  productionBatches,
  productionBatchItems,
  ORDER_ITEM_CONDITION_NOTE_MAX,
  ORDER_ITEM_CONDITION_NOTE_MIN,
} from "@ammari/db/schema";
import { ActionError, FieldError } from "../errors";
import type { Tx } from "../db";
import { allocateDefectSale, lineOutflowValue, toCentiQty, type LineDefectTotals } from "../inventory/defect-valuation";
import { jakartaDate } from "../jakarta-day";

// Selling defect units through a manual order (accounting-decisions.md Keputusan 31,
// docs/plans/suppliers-goods-receipt.md D31). A "Stok cacat" order line draws from the SKU's defect
// stock (defect_movements), never from sellable stock (stock_movements): it writes one 'sale' row per
// source line it takes units from (FIFO, oldest line first), valued at that line's carried defect value
// (lineOutflowValue, the same rule a return or a release uses), naming the order line. A cancel before
// shipping writes each sale row's exact 'reversal'. Nothing here reads or writes stock_movements,
// stock_reservations or the TikTok outbox, so the storefront, the cart and the TikTok stock push (which
// only ever read stock_movements) never see defect stock.
//
// Lock order (§5 of the plan): the source DOCUMENT rows (production_batches, sorted by id) before any
// product_variants row, the same order every receipt, disposition and batch close takes. The caller
// (decrementStockForOrderItems / restoreStockForOrderItems) holds the order row already; nothing that
// locks a batch ever locks an order, so the three-level order order → batch → variant has no cycle.

/** The condition note rule (also the order_items_condition_note_check backstop). Null when valid. */
export function conditionNoteProblem(note: string | null | undefined): string | null {
  const trimmed = note?.trim() ?? "";
  if (trimmed.length < ORDER_ITEM_CONDITION_NOTE_MIN) return `Catatan kondisi wajib diisi (minimal ${ORDER_ITEM_CONDITION_NOTE_MIN} karakter), misalnya "jahitan lengan lepas".`;
  if (trimmed.length > ORDER_ITEM_CONDITION_NOTE_MAX) return `Catatan kondisi maksimal ${ORDER_ITEM_CONDITION_NOTE_MAX} karakter.`;
  return null;
}

interface CandidateLine {
  lineId: string;
  batchId: string;
  sku: string;
  held: number;
}

/** Batch lines that hold defect units of these SKUs, oldest first (by their first defect row). Unlocked:
 * the caller locks their batches, then re-reads under the locks (lockedCandidateLines). */
async function candidateLines(tx: Tx, skus: readonly string[]): Promise<CandidateLine[]> {
  if (skus.length === 0) return [];
  const rows = await tx
    .select({
      lineId: defectMovements.productionBatchItemId,
      batchId: productionBatchItems.productionBatchId,
      sku: defectMovements.sku,
      held: sql<string>`sum(${defectMovements.qty})`,
      first: sql<Date>`min(${defectMovements.createdAt})`,
    })
    .from(defectMovements)
    .innerJoin(productionBatchItems, eq(productionBatchItems.id, defectMovements.productionBatchItemId))
    .where(inArray(defectMovements.sku, [...skus]))
    .groupBy(defectMovements.productionBatchItemId, productionBatchItems.productionBatchId, defectMovements.sku)
    .having(sql`sum(${defectMovements.qty}) > 0`)
    .orderBy(sql`min(${defectMovements.createdAt})`, asc(defectMovements.productionBatchItemId));
  return rows.map((row) => ({ lineId: row.lineId!, batchId: row.batchId, sku: row.sku!, held: Number(row.held) }));
}

/** SELECT ... FOR UPDATE on each batch row, in id order (deadlock-free across concurrent callers). */
async function lockBatches(tx: Tx, batchIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(batchIds)].sort()) {
    await tx.select({ id: productionBatches.id }).from(productionBatches).where(eq(productionBatches.id, id)).for("update");
  }
}

/** Step 1 of a defect sale, BEFORE any variant lock: lock the batches whose lines hold defect units of
 * these SKUs. Returns the locked batch ids; only their lines are sold from (a line of a batch that
 * gained defects after this read is simply not used by this sale). */
export async function lockDefectSourcesForSkus(tx: Tx, skus: readonly string[]): Promise<Set<string>> {
  const lines = await candidateLines(tx, skus);
  const batchIds = [...new Set(lines.map((line) => line.batchId))];
  await lockBatches(tx, batchIds);
  return new Set(batchIds);
}

/** The line's net rejects and net outflows (each net of its own reversals, a reversal attributed to the
 * type of the row it reverses): the input of lineOutflowValue. Under the batch lock. */
async function lineTotals(tx: Tx, lineId: string): Promise<LineDefectTotals> {
  const reversed = alias(defectMovements, "reversed");
  const category = sql`coalesce(${reversed.type}, ${defectMovements.type})`;
  const [row] = await tx
    .select({
      rejectedQty: sql<string>`coalesce(sum(${defectMovements.qty}) filter (where ${category} = 'reject'), 0)`,
      rejectedValue: sql<string>`coalesce(sum(${defectMovements.valueAmount}) filter (where ${category} = 'reject'), 0)::bigint`,
      outQty: sql<string>`coalesce(-sum(${defectMovements.qty}) filter (where ${category} <> 'reject'), 0)`,
      outValue: sql<string>`coalesce(-sum(${defectMovements.valueAmount}) filter (where ${category} <> 'reject'), 0)::bigint`,
      revalued: sql<boolean>`coalesce(bool_or(${defectMovements.type} = 'revaluation'), false)`,
    })
    .from(defectMovements)
    .leftJoin(reversed, eq(reversed.id, defectMovements.reversesMovementId))
    .where(eq(defectMovements.productionBatchItemId, lineId));
  return {
    rejectedQty: Number(row?.rejectedQty ?? 0),
    rejectedValue: Number(row?.rejectedValue ?? 0),
    outQty: Number(row?.outQty ?? 0),
    outValue: Number(row?.outValue ?? 0),
    ...(row?.revalued === true ? { revalued: true } : {}),
  };
}

export interface DefectSaleItem {
  id: string;
  sku: string;
  qty: number;
}

/** Step 2, under the batch locks (lockDefectSourcesForSkus) and the variant locks: for each defect line,
 * take its pcs from the SKU's held defect units (FIFO over the locked batches' lines), one 'sale' row per
 * source line, and snapshot the per-pcs carried value onto order_items.unit_cost. Refuses (FieldError
 * named after the SKU) more than the defect stock on hand. */
export async function sellDefectUnitsForOrderItems(
  tx: Tx,
  items: readonly DefectSaleItem[],
  lockedBatchIds: ReadonlySet<string>,
  actorStaffUserId: string | null,
): Promise<void> {
  if (items.length === 0) return;
  if (actorStaffUserId === null) throw new Error("a defect sale is always recorded by a staff user");
  const occurredAt = jakartaDate();
  const sorted = [...items].sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
  for (const item of sorted) {
    const lines = (await candidateLines(tx, [item.sku])).filter((line) => lockedBatchIds.has(line.batchId));
    const available = lines.reduce((sum, line) => sum + Math.floor(line.held), 0);
    const allocation = allocateDefectSale(lines, item.qty);
    if (!allocation) {
      throw new FieldError(item.sku, available <= 0 ? `Tidak ada stok cacat untuk SKU ${item.sku}.` : `Stok cacat SKU ${item.sku} tidak cukup (tersisa ${available}).`);
    }
    let total = 0;
    for (const part of allocation) {
      const totals = await lineTotals(tx, part.line.lineId);
      // The ledger itself must agree with the grouped read (both under the batch lock).
      if (toCentiQty(totals.rejectedQty) - toCentiQty(totals.outQty) < toCentiQty(part.qty)) throw new Error(`defect line ${part.line.lineId} holds less than its grouped read`);
      const value = lineOutflowValue(totals, part.qty);
      total += value;
      await tx.insert(defectMovements).values({
        itemKind: "sku",
        sku: item.sku,
        type: "sale",
        qty: -part.qty,
        valueAmount: -value,
        productionBatchItemId: part.line.lineId,
        orderItemId: item.id,
        occurredAt,
        createdByStaffUserId: actorStaffUserId,
        // D30: stamped after the batch lock, so a batch close that waited for this sale orders after it.
        createdAt: sql`clock_timestamp()`,
      });
    }
    // unit_cost is locked at this moment (order_items' own doc comment), like a sellable line's.
    await tx.update(orderItems).set({ unitCost: Math.round(total / item.qty) }).where(eq(orderItems.id, item.id));
  }
}

/** Cancel of an order whose defect units already left (to_ship): every live 'sale' row of its defect
 * lines gets its exact 'reversal' (same item, source line and order line; qty and value negated), so
 * the units are back in defect stock at exactly the value they left at. Locks the batches first. */
export async function restoreDefectUnitsForOrder(tx: Tx, orderId: string, actorStaffUserId: string | null, orderNo: string): Promise<void> {
  const sales = await tx
    .select({ movement: defectMovements, batchId: productionBatchItems.productionBatchId })
    .from(defectMovements)
    .innerJoin(orderItems, eq(orderItems.id, defectMovements.orderItemId))
    .innerJoin(productionBatchItems, eq(productionBatchItems.id, defectMovements.productionBatchItemId))
    .where(and(eq(orderItems.orderId, orderId), eq(defectMovements.type, "sale"), isNull(defectMovements.reversedAt)))
    .orderBy(asc(defectMovements.createdAt), asc(defectMovements.id));
  if (sales.length === 0) return;
  if (actorStaffUserId === null) throw new Error("a defect sale is only cancelled by a staff user");
  await lockBatches(tx, sales.map((row) => row.batchId));
  const occurredAt = jakartaDate();
  for (const { movement } of sales) {
    const [stamped] = await tx
      .update(defectMovements)
      .set({ reversedAt: new Date(), reversedByStaffUserId: actorStaffUserId })
      .where(and(eq(defectMovements.id, movement.id), isNull(defectMovements.reversedAt)))
      .returning({ id: defectMovements.id });
    if (!stamped) throw new ActionError("Stok cacat pesanan ini sudah dikembalikan sebelumnya.");
    await tx.insert(defectMovements).values({
      itemKind: movement.itemKind,
      sku: movement.sku,
      type: "reversal",
      qty: -movement.qty,
      valueAmount: -movement.valueAmount,
      productionBatchItemId: movement.productionBatchItemId,
      orderItemId: movement.orderItemId,
      occurredAt,
      reversesMovementId: movement.id,
      note: `Pesanan ${orderNo} dibatalkan`,
      createdByStaffUserId: actorStaffUserId,
      createdAt: sql`clock_timestamp()`,
    });
  }
}

/** Whether an order has a defect line (no return or exchange for those, D31). */
export async function orderHasDefectLines(tx: Tx, orderId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(and(eq(orderItems.orderId, orderId), eq(orderItems.stockSource, "defect")))
    .limit(1);
  return row !== undefined;
}
