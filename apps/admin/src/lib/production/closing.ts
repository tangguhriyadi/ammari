import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  defectMovements,
  productionBatchClosingLines,
  productionBatchClosings,
  productionBatches,
  productionBatchItems,
  productVariants,
  stockMovements,
  type productionBatches as ProductionBatchesTable,
} from "@ammari/db/schema";
import { batchWipBeforeClose, type ProductionBatchSnapshot } from "@ammari/accounting";
import { loadProductionBatchSnapshots, type Database as LedgerDatabase } from "@ammari/accounting/runner";
import { currentBalanceForSkuLocked, lockVariantForUpdate } from "@ammari/commerce/stock";
import { getDefectDispositionsByBatchLine } from "@/lib/defects/queries";
import { ActionError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database, type Tx } from "@/lib/db";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import { getBatchQuantitiesByLine } from "@/lib/receipts/production";
import { lockProductionBatchForUpdate } from "./db";
import { acceptsBatchReceipts, batchReceiptProgressStatus } from "./receipt-status";
import { computeClose, computeReopen, sumAmounts, type ClosingComputation, type ClosingCostLine, type ClosingLineAmounts, type ClosingLineInput } from "./closing-math";

// "Tutup batch" and its reopen for a batch costed on delivered pcs (docs/plans/suppliers-goods-
// receipt.md §4.4, D30). One transaction each; lock order as every batch write: the batch row FIRST
// (the caller holds it), then the variant rows in sorted SKU order. The journals are derived from
// the rows written here by the posting runner (production_batch, id, close:<seq> / reopen:<seq>).

type BatchRow = typeof ProductionBatchesTable.$inferSelect;

interface BatchLineRow {
  id: string;
  sku: string;
  productId: string;
  unitCostAmount: number;
}

async function batchLines(db: Database, batchId: string): Promise<BatchLineRow[]> {
  return db
    .select({ id: productionBatchItems.id, sku: productionBatchItems.sku, productId: productVariants.productId, unitCostAmount: productionBatchItems.unitCostAmount })
    .from(productionBatchItems)
    .innerJoin(productVariants, eq(productVariants.sku, productionBatchItems.sku))
    .where(eq(productionBatchItems.productionBatchId, batchId))
    .orderBy(productionBatchItems.sku);
}

async function lockVariantsInOrder(tx: Tx, skus: readonly string[]): Promise<void> {
  for (const sku of [...new Set(skus)].sort()) {
    if (!(await lockVariantForUpdate(tx, sku))) throw new Error(`variant ${sku} not found for a batch line`);
  }
}

async function onHandBySku(db: Database, skus: readonly string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  for (const sku of [...new Set(skus)].sort()) result.set(sku, (await currentBalanceForSkuLocked(db as Tx, sku)).qty);
  return result;
}

async function batchSnapshot(db: Database, batchId: string): Promise<ProductionBatchSnapshot> {
  const [snapshot] = await loadProductionBatchSnapshots(db as unknown as LedgerDatabase, [batchId]);
  if (!snapshot) throw new Error(`production batch ${batchId} has no ledger snapshot`);
  return snapshot;
}

/** The close's inputs, read inside the caller's transaction (or unlocked, for the preview). */
async function closeInputs(db: Database, batchId: string) {
  const lines = await batchLines(db, batchId);
  const [quantities, dispositions, onHand, snapshot] = await Promise.all([
    getBatchQuantitiesByLine(batchId, db),
    getDefectDispositionsByBatchLine(lines.map((line) => line.id), db),
    onHandBySku(db, lines.map((line) => line.sku)),
    batchSnapshot(db, batchId),
  ]);
  if (snapshot.fabricConsumed === null) throw new ActionError("Pemakaian kain batch ini tidak ditemukan, HPP akhir tidak bisa dihitung.");
  const costLines: ClosingCostLine[] = snapshot.costLines.map((line) => ({
    costType: line.costType ?? "fixed",
    unitPrice: line.unitPrice ?? 0,
    total: line.total,
    productId: line.productId ?? null,
  }));
  const inputs: ClosingLineInput[] = lines.map((line) => {
    const disposition = dispositions.get(line.id);
    return {
      lineId: line.id,
      sku: line.sku,
      productId: line.productId,
      provisionalUnitCost: line.unitCostAmount,
      accepted: quantities.get(line.id)?.received ?? 0,
      held: disposition?.held ?? 0,
      heldValue: disposition?.heldValue ?? 0,
      released: disposition?.released ?? 0,
      defectSold: disposition?.sold ?? 0,
    };
  });
  // delivered = accepted + held + released + defect sold must be the ledger's settled pcs (accepted +
  // rejected − returned): a new defect disposition kind would otherwise break the fee base silently.
  for (const input of inputs) {
    const settled = quantities.get(input.lineId)?.settled ?? 0;
    if (input.accepted + input.held + input.released + input.defectSold !== settled) throw new Error(`batch line ${input.lineId}: delivered pcs disagree with settled (${settled})`);
  }
  const computation = computeClose({ materialCost: snapshot.fabricConsumed + snapshot.accessoryConsumed, costLines, lines: inputs, onHandBySku: onHand });
  return { lines, computation, snapshot };
}

export interface ClosePreview extends ClosingComputation {
  /** The batch's 1-1503 right now (what the close credits). */
  wip: number | null;
  /** WIP − adjustments: to 5-1201 (or 6-4102 when nothing was delivered). */
  residual: number | null;
}

/** The close dialog's numbers, unlocked (the close recomputes everything under its locks). Cost data:
 * callers gate it behind finance.view_profit. Null when the batch cannot be closed this way. */
export async function getClosePreview(batchId: string, db: Database = defaultDb): Promise<ClosePreview | null> {
  const [batch] = await db.select().from(productionBatches).where(eq(productionBatches.id, batchId)).limit(1);
  if (!batch || batch.status !== "posted" || batch.costingMethod !== "delivered" || !acceptsBatchReceipts(batch)) return null;
  const { computation, snapshot } = await closeInputs(db, batchId);
  const wip = batchWipBeforeClose(snapshot);
  return { ...computation, wip, residual: wip === null ? null : wip - computation.adjustmentTotal };
}

async function nextSeq(tx: Tx, batchId: string): Promise<number> {
  const [last] = await tx
    .select({ seq: productionBatchClosings.seq })
    .from(productionBatchClosings)
    .where(and(eq(productionBatchClosings.productionBatchId, batchId), eq(productionBatchClosings.kind, "close")))
    .orderBy(desc(productionBatchClosings.seq))
    .limit(1);
  return (last?.seq ?? 0) + 1;
}

async function writeClosingRows(
  tx: Tx,
  params: { batch: BatchRow; kind: "close" | "reopen"; seq: number; reversesClosingId: string | null; reason: string | null; lines: readonly ClosingLineAmounts[]; actorStaffUserId: string },
) {
  const closedOn = todayInJakarta();
  const [closing] = await tx
    .insert(productionBatchClosings)
    .values({
      productionBatchId: params.batch.id,
      kind: params.kind,
      seq: params.seq,
      reversesClosingId: params.reversesClosingId,
      closedOn,
      reason: params.reason,
      createdByStaffUserId: params.actorStaffUserId,
      // clock_timestamp(), not now(): taken AFTER the batch lock, so every receipt or return the
      // close waited for has an earlier created_at. The ledger's W (batchWipAtClosing) is "every
      // record created up to the close", and now() (the transaction start) could precede them.
      createdAt: sql`clock_timestamp()`,
    })
    .returning();
  if (!closing) throw new Error("failed to insert production batch closing");
  const lineRows =
    params.lines.length === 0
      ? []
      : await tx
          .insert(productionBatchClosingLines)
          .values(
            params.lines.map((line) => ({
              closingId: closing.id,
              productionBatchItemId: line.lineId,
              sku: line.sku,
              provisionalUnitCost: line.provisionalUnitCost,
              finalUnitCost: line.finalUnitCost,
              deliveredQty: line.deliveredQty,
              acceptedQty: line.acceptedQty,
              inStockQty: line.inStockQty,
              heldQty: line.heldQty,
              releasedQty: line.releasedQty,
              defectSoldQty: line.defectSoldQty,
              stockAmount: line.stockAmount,
              soldAmount: line.soldAmount,
              defectAmount: line.defectAmount,
              releasedAmount: line.releasedAmount,
            })),
          )
          .returning();
  const note = `${params.batch.batchNo} · ${params.kind === "close" ? "HPP akhir (tutup batch)" : "batch dibuka kembali"}`;
  const stockRows = params.lines.filter((line) => line.stockAmount !== 0);
  const stock =
    stockRows.length === 0
      ? []
      : await tx
          .insert(stockMovements)
          .values(
            stockRows.map((line) => ({
              sku: line.sku,
              qty: 0,
              valueAmount: line.stockAmount,
              type: "revaluation" as const,
              refType: "production_batch_closing" as const,
              refId: closing.id,
              note,
              createdByStaffUserId: params.actorStaffUserId,
            })),
          )
          .returning();
  const defectRows = params.lines.filter((line) => line.defectAmount !== 0);
  const defects =
    defectRows.length === 0
      ? []
      : await tx
          .insert(defectMovements)
          .values(
            defectRows.map((line) => ({
              itemKind: "sku" as const,
              sku: line.sku,
              type: "revaluation" as const,
              qty: 0,
              valueAmount: line.defectAmount,
              productionBatchItemId: line.lineId,
              productionBatchClosingId: closing.id,
              occurredAt: closedOn,
              note,
              createdByStaffUserId: params.actorStaffUserId,
            })),
          )
          .returning();
  return { closing, lines: lineRows, stock, defects };
}

/** "Tutup batch" for a 'delivered' batch, inside the caller's transaction, which already locked the
 * batch row (`before`). Final HPP over delivered pcs, the revaluation rows, the closing record, and
 * receipt_status 'closed'. A batch with nothing delivered closes too (its whole cost is a loss). */
export async function closeDeliveredBatchInTx(tx: Tx, before: BatchRow, reason: string | null, actorStaffUserId: string) {
  if (before.costingMethod !== "delivered") throw new Error("closeDeliveredBatchInTx: not a delivered-costing batch");
  if (!acceptsBatchReceipts(before)) throw new ActionError("Batch ini sudah ditutup.");
  const lines = await batchLines(tx, before.id);
  await lockVariantsInOrder(tx, lines.map((line) => line.sku));
  const { computation } = await closeInputs(tx, before.id);
  const seq = await nextSeq(tx, before.id);
  const written = await writeClosingRows(tx, { batch: before, kind: "close", seq, reversesClosingId: null, reason, lines: computation.lines, actorStaffUserId });

  const [after] = await tx
    .update(productionBatches)
    .set({ receiptStatus: "closed", closedAt: new Date(), closedByStaffUserId: actorStaffUserId, closeReason: reason })
    .where(eq(productionBatches.id, before.id))
    .returning();
  if (!after) throw new Error("failed to close production batch");
  await writeAuditLog(tx, {
    actorStaffUserId,
    action: "close",
    entityType: "production_batch",
    entityId: before.id,
    before,
    after: { batch: after, closing: written.closing, lines: written.lines, finalUnitCostByProduct: Object.fromEntries(computation.finalByProduct), adjustmentTotal: computation.adjustmentTotal },
  });
  return { batch: after, closing: written.closing, computation };
}

/** Reverse the active close of a 'delivered' batch, inside the caller's transaction (batch row already
 * locked): "Batalkan penutupan", or a return to the tailor on a closed batch (D18), which calls this
 * BEFORE it values the return so the return leaves at the provisional HPP. Sets receipt_status back
 * from the lines and stamps the reopen columns. */
export async function reopenDeliveredBatchInTx(tx: Tx, before: BatchRow, reason: string, actorStaffUserId: string) {
  if (before.costingMethod !== "delivered" || before.receiptStatus !== "closed") throw new ActionError("Batch ini tidak sedang ditutup.");
  const [close] = await tx
    .select()
    .from(productionBatchClosings)
    .where(eq(productionBatchClosings.productionBatchId, before.id))
    .orderBy(desc(productionBatchClosings.seq), desc(productionBatchClosings.kind))
    .limit(1);
  if (!close || close.kind !== "close") throw new Error(`closed delivered batch ${before.batchNo} has no active close`);
  const closeLines = await tx.select().from(productionBatchClosingLines).where(eq(productionBatchClosingLines.closingId, close.id));
  await lockVariantsInOrder(tx, closeLines.map((line) => line.sku));
  const [onHand, dispositions] = await Promise.all([
    onHandBySku(tx, closeLines.map((line) => line.sku)),
    getDefectDispositionsByBatchLine(closeLines.map((line) => line.productionBatchItemId), tx),
  ]);
  const lines = computeReopen({
    close: closeLines.map((line) => ({ ...line, lineId: line.productionBatchItemId })),
    onHandBySku: onHand,
    heldNowByLine: new Map(
      closeLines.map((line) => {
        const now = dispositions.get(line.productionBatchItemId);
        return [line.productionBatchItemId, { held: now?.held ?? 0, heldValue: now?.heldValue ?? 0, sold: now?.sold ?? 0 }];
      }),
    ),
  });
  if (sumAmounts(lines) !== -sumAmounts(closeLines)) throw new Error("reopen does not reverse its close");
  const written = await writeClosingRows(tx, { batch: before, kind: "reopen", seq: close.seq, reversesClosingId: close.id, reason, lines, actorStaffUserId });

  const progress = await batchProgress(tx, before.id);
  const [after] = await tx
    .update(productionBatches)
    .set({ receiptStatus: batchReceiptProgressStatus(progress), reopenedAt: new Date(), reopenedByStaffUserId: actorStaffUserId, reopenReason: reason })
    .where(eq(productionBatches.id, before.id))
    .returning();
  if (!after) throw new Error("failed to reopen production batch");
  await writeAuditLog(tx, { actorStaffUserId, action: "reopen", entityType: "production_batch", entityId: before.id, before, after: { batch: after, closing: written.closing, lines: written.lines } });
  return { batch: after, closing: written.closing };
}

async function batchProgress(tx: Tx, batchId: string) {
  const [lines, quantities] = await Promise.all([
    tx.select({ id: productionBatchItems.id, qty: productionBatchItems.qty }).from(productionBatchItems).where(eq(productionBatchItems.productionBatchId, batchId)),
    getBatchQuantitiesByLine(batchId, tx),
  ]);
  return lines.map((line) => ({ planned: line.qty, received: quantities.get(line.id)?.received ?? 0, rejected: quantities.get(line.id)?.rejected ?? 0 }));
}

export interface BatchClosingView {
  seq: number;
  kind: "close" | "reopen";
  closedOn: string;
  createdAt: Date;
  lines: ClosingLineAmounts[];
}

/** The active close of a batch, with its per-line amounts (final HPP), or null. Cost data. */
export async function getActiveClosing(batchId: string, db: Database = defaultDb): Promise<BatchClosingView | null> {
  const [last] = await db
    .select()
    .from(productionBatchClosings)
    .where(eq(productionBatchClosings.productionBatchId, batchId))
    .orderBy(desc(productionBatchClosings.seq), desc(productionBatchClosings.kind))
    .limit(1);
  if (!last || last.kind !== "close") return null;
  const lines = await db.select().from(productionBatchClosingLines).where(inArray(productionBatchClosingLines.closingId, [last.id]));
  return { seq: last.seq, kind: last.kind, closedOn: last.closedOn, createdAt: last.createdAt, lines: lines.map((line) => ({ ...line, lineId: line.productionBatchItemId })) };
}

/** "Batalkan penutupan" (inventory.manage, with a reason): reverse the active close of a 'delivered'
 * batch so more output can be received or a receipt corrected; "Tutup batch" again recomputes. */
export async function reopenClosedBatch(batchId: string, reason: string, actorStaffUserId: string, db: Database = defaultDb) {
  const trimmed = reason.trim();
  if (trimmed === "") throw new ActionError("Alasan wajib diisi.");
  return db.transaction(async (tx) => {
    const before = await lockProductionBatchForUpdate(tx, batchId);
    if (!before) throw new ActionError("Batch tidak ditemukan.");
    if (before.costingMethod !== "delivered") throw new ActionError("Batch ini memakai cara lama (HPP dari rencana). Buka kembali lewat pengembalian barang cacat ke penjahit.");
    return reopenDeliveredBatchInTx(tx, before, trimmed, actorStaffUserId);
  });
}
