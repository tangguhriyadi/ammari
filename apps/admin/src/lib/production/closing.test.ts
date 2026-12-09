import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runPosting, type Database as LedgerDatabase } from "@ammari/accounting/runner";
import {
  costComponents,
  defectMovements,
  fiscalPeriods,
  journalEntries,
  journalLines,
  productionBatchClosings,
  productionBatches,
  productionBatchItems,
  stockMovements,
  suppliers,
} from "@ammari/db/schema";
import { insertProductVariant, insertStaffUser, insertVariantForProduct } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { createOrder } from "@ammari/commerce/orders";
import { currentBalanceForSkuLocked } from "@ammari/commerce/stock";
import { disposeDefects, returnDefectsToSupplier } from "@/lib/defects/dispositions";
import { getLineDefectTotals } from "@/lib/defects/queries";
import { recordFabricPurchase } from "@/lib/inventory/fabric-stock";
import { createDraft, postBatch } from "@/lib/production/queries";
import { closeBatchShort, getBatchReceiptSummary, postGoodsReceiptForBatch } from "@/lib/receipts/production";
import { reverseGoodsReceipt } from "@/lib/receipts/queries";
import { getBatchPaymentSummary } from "@/lib/supplier-payments/batch-payments";
import { getReconciliation } from "@/lib/accounting/reconciliation";
import { getClosePreview, reopenClosedBatch } from "./closing";

// D30 (docs/plans/suppliers-goods-receipt.md §4.4, accounting-decisions.md Keputusan 30) through the
// real write paths and the posting runner: receipts above and below plan, the tailor's fee on
// delivered pcs (defects included) in 2-1102, "Tutup batch" fixing the final HPP with units already
// sold (sold-not-shipped included), a close in a closed month, and the reopen reversing it. The clock
// is faked (December 2026); every test rolls back.

afterEach(() => {
  vi.useRealTimers();
});

function setToday(day: string) {
  vi.useFakeTimers({ now: new Date(`${day}T03:00:00Z`), toFake: ["Date"] });
}

async function postAll(tx: TestTx) {
  const result = await runPosting(tx as unknown as LedgerDatabase, { trigger: "cron" });
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
  expect(result.failedCount).toBe(0);
  return result;
}

// Cyra Dress Abaya: XL 16 + L 10 planned (26). 10 yards for 1.300.000, jahit 40.000/pcs by the tailor,
// pola 60.000 flat without a payee. Provisional HPP = ceil(total planned cost / 26).
const FABRIC = 1_300_000;
const RATE = 40_000;
const POLA = 60_000;
const POST_COST = FABRIC + POLA;
const H = Math.ceil((FABRIC + 26 * RATE + POLA) / 26);

async function cyraBatch(tx: TestTx) {
  setToday("2026-12-02");
  const staff = await insertStaffUser(tx);
  const { fabric, color, variant: xl } = await insertProductVariant(tx);
  const { variant: l } = await insertVariantForProduct(tx, fabric.id, color.id, {}, "L");
  const [tailor] = await tx.insert(suppliers).values({ name: `Uji Penjahit Cyra ${randomUUID().slice(0, 8)}` }).returning();
  const [sewing] = await tx.insert(costComponents).values({ name: `Ongkos jahit ${randomUUID().slice(0, 8)}`, unit: "pcs", costType: "variable" }).returning();
  const [pola] = await tx.insert(costComponents).values({ name: `Pola ${randomUUID().slice(0, 8)}`, unit: "pcs", costType: "fixed" }).returning();
  await recordFabricPurchase({ fabricId: fabric.id, qty: 10, totalAmountPaid: FABRIC, purchasedAt: "2026-09-01" }, null, tx);
  const draft = await createDraft(
    {
      fabricId: fabric.id,
      producedAt: "2026-12-02",
      fabricYards: 10,
      fabricUsages: [{ fabricColorId: null, yards: 10 }],
      lines: [
        { sku: xl.sku, qty: 16 },
        { sku: l.sku, qty: 10 },
      ],
      extraCosts: [
        { costComponentId: sewing!.id, unitPrice: RATE, supplierId: tailor!.id },
        { costComponentId: pola!.id, unitPrice: POLA, supplierId: null },
      ],
    },
    staff.id,
    tx,
  );
  await postBatch(draft.id, staff.id, tx);
  const [row] = await tx.select().from(productionBatches).where(eq(productionBatches.id, draft.id));
  expect(row!.costingMethod).toBe("delivered");
  const lines = await tx.select().from(productionBatchItems).where(eq(productionBatchItems.productionBatchId, draft.id));
  const lineXl = lines.find((line) => line.sku === xl.sku)!;
  const lineL = lines.find((line) => line.sku === l.sku)!;
  expect(lineXl.unitCostAmount).toBe(H);
  return { staff, tailor: tailor!, batch: draft, xl, l, lineXl, lineL };
}

function receive(tx: TestTx, batchId: string, staffId: string, day: string, lines: { productionBatchItemId: string; qtyAccepted: number; qtyRejected?: number }[]) {
  setToday(day);
  return postGoodsReceiptForBatch({ batchId, receivedAt: day, lines }, staffId, tx);
}

/** Σ (credit − debit) of the active journals' lines on an account, optionally for one supplier. */
async function ledger(tx: TestTx, accountCode: string, filter: { supplierId?: string; sourceId?: string } = {}): Promise<number> {
  const rows = (await tx.execute(sql`
    select coalesce(sum(l.credit - l.debit), 0)::bigint as net
    from journal_lines l join journal_entries e on e.id = l.entry_id
    where l.account_code = ${accountCode}
      ${filter.supplierId ? sql`and l.supplier_id = ${filter.supplierId}` : sql``}
      ${filter.sourceId ? sql`and e.source_id = ${filter.sourceId}` : sql``}
  `)) as unknown as { net: string }[];
  return Number(rows[0]?.net ?? 0);
}

async function activeJournal(tx: TestTx, sourceId: string, sourceEvent: string) {
  const [entry] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.sourceId, sourceId), eq(journalEntries.sourceEvent, sourceEvent), eq(journalEntries.kind, "system"), sql`${journalEntries.reversedByEntryId} is null`));
  if (!entry) return null;
  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entry.id)).orderBy(asc(journalLines.lineNo));
  const net = (code: string) => lines.filter((line) => line.accountCode === code).reduce((sum, line) => sum + line.debit - line.credit, 0);
  return { entry, net, accounts: new Set(lines.map((line) => line.accountCode)) };
}

async function expectReconciled(tx: TestTx, asOf: string, batchId: string) {
  const report = await getReconciliation(asOf, tx);
  for (const row of report.stockAccounts) expect(row.difference, row.accountCode).toBe(0);
  const wip = report.wipBatches.find((row) => row.batchId === batchId);
  if (wip) expect(wip.difference).toBe(0);
}

describe("D30 receipts: more or fewer than planned, the fee on delivered pcs", () => {
  test("over-delivery is received (no cap), defects are paid, a return to the tailor takes its fee back; 2-1102 = delivered × rate", async () => {
    await withRollback(async (tx) => {
      const { staff, tailor, batch, lineXl, lineL } = await cyraBatch(tx);
      await receive(tx, batch.id, staff.id, "2026-12-05", [{ productionBatchItemId: lineXl.id, qtyAccepted: 11, qtyRejected: 1 }]);
      // 8 more XL: 20 of 16 planned, accepted without any error.
      await receive(tx, batch.id, staff.id, "2026-12-08", [{ productionBatchItemId: lineXl.id, qtyAccepted: 8 }]);
      const { status } = await receive(tx, batch.id, staff.id, "2026-12-09", [{ productionBatchItemId: lineL.id, qtyAccepted: 10 }]);
      expect(status).toBe("received");
      // Every planned pcs is in, yet the batch still takes receipts until it is closed.
      await receive(tx, batch.id, staff.id, "2026-12-10", [{ productionBatchItemId: lineL.id, qtyAccepted: 1 }]);

      const summary = (await getBatchReceiptSummary(batch.id, tx))!;
      expect(summary.acceptsReceipts).toBe(true);
      expect(summary.lines.find((line) => line.id === lineXl.id)).toMatchObject({ planned: 16, delivered: 20, outstanding: -4 });
      expect(summary.lines.find((line) => line.id === lineL.id)).toMatchObject({ planned: 10, delivered: 11, outstanding: -1 });

      await postAll(tx);
      // 31 pcs delivered (the defective one included) × 40.000.
      expect(await ledger(tx, "2-1102", { supplierId: tailor.id })).toBe(31 * RATE);
      expect(await activeJournal(tx, batch.id, "wip_close")).toBeNull();

      setToday("2026-12-11");
      await returnDefectsToSupplier({ source: { productionBatchItemId: lineXl.id }, qty: 1, reason: "Jahitan lepas", occurredAt: "2026-12-11" }, staff.id, tx);
      await postAll(tx);
      expect(await ledger(tx, "2-1102", { supplierId: tailor.id })).toBe(30 * RATE);
      // The payment cap follows: max(planned 26, delivered 30) pcs while open.
      const payments = (await getBatchPaymentSummary(batch.id, tx))!;
      expect(payments.payees.find((payee) => payee.supplierId === tailor.id)?.tagihan).toBe(30 * RATE);
      await expectReconciled(tx, "2026-12-31", batch.id);
    });
  });
});

describe("D30 Tutup batch", () => {
  test("under-delivery with units already sold (not shipped yet): one adjustment, stock revalued via the moving average, no 6-4102", async () => {
    await withRollback(async (tx) => {
      const { staff, tailor, batch, xl, l, lineXl, lineL } = await cyraBatch(tx);
      await receive(tx, batch.id, staff.id, "2026-12-05", [
        { productionBatchItemId: lineXl.id, qtyAccepted: 11, qtyRejected: 1 },
        { productionBatchItemId: lineL.id, qtyAccepted: 8 },
      ]);
      // 3 XL sold and packed, not shipped yet (1-1505).
      setToday("2026-12-06");
      await createOrder(
        { channelId: "whatsapp", orderDate: "2026-12-06", items: [{ sku: xl.sku, qty: 3, unitPrice: 399_000 }], discountAmount: 0, shippingAmount: 0, status: "to_ship" },
        staff.id,
        tx,
      );

      setToday("2026-12-20");
      const preview = (await getClosePreview(batch.id, tx))!;
      const F = Math.ceil((POST_COST + 20 * RATE) / 20);
      const d = F - H;
      expect(preview.deliveredPcs).toBe(20);
      expect([...preview.finalByProduct.values()].every((value) => value === F)).toBe(true);
      expect(preview.residual).toBe(POST_COST + 20 * RATE - 20 * F);

      await closeBatchShort(batch.id, "", staff.id, tx);
      const [after] = await tx.select().from(productionBatches).where(eq(productionBatches.id, batch.id));
      expect(after).toMatchObject({ receiptStatus: "closed", closeReason: null });

      // Moving average: the XL still on hand (8) now carry the final HPP.
      expect(await currentBalanceForSkuLocked(tx, xl.sku)).toEqual({ qty: 8, valueAmount: 8 * F });
      expect(await currentBalanceForSkuLocked(tx, l.sku)).toEqual({ qty: 8, valueAmount: 8 * F });
      const [revaluation] = await tx.select().from(stockMovements).where(and(eq(stockMovements.sku, xl.sku), eq(stockMovements.type, "revaluation")));
      expect(revaluation).toMatchObject({ qty: 0, valueAmount: 8 * d, refType: "production_batch_closing" });
      // The defect held from XL carries the final HPP too.
      const totals = await getLineDefectTotals({ productionBatchItemId: lineXl.id }, tx);
      expect(totals.rejectedValue - totals.outValue).toBe(F);

      await postAll(tx);
      const close = (await activeJournal(tx, batch.id, "close:1"))!;
      expect(close.entry.entryDate).toBe("2026-12-20");
      expect(close.net("1-1504")).toBe(16 * d);
      expect(close.net("5-1101")).toBe(3 * d);
      expect(close.net("1-1506")).toBe(d);
      expect(close.net("5-1201")).toBe(POST_COST + 20 * RATE - 20 * F);
      expect(close.accounts.has("6-4102")).toBe(false);
      expect(close.accounts.has("1-1505")).toBe(false);
      // The batch's WIP is zero, and the fee owed is 20 delivered pcs.
      const wipRows = (await tx.execute(sql`
        select coalesce(sum(l.debit - l.credit), 0)::bigint as net from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account_code = '1-1503' and (e.source_id = ${batch.id}
          or e.source_id in (select gri.id::text from goods_receipt_items gri join goods_receipts gr on gr.id = gri.goods_receipt_id where gr.production_batch_id = ${batch.id}))
      `)) as unknown as { net: string }[];
      expect(Number(wipRows[0]!.net)).toBe(0);
      expect(await ledger(tx, "2-1102", { supplierId: tailor.id })).toBe(20 * RATE);
      await expectReconciled(tx, "2026-12-31", batch.id);
      // A second run changes nothing.
      expect(await postAll(tx)).toMatchObject({ insertedCount: 0, reversedCount: 0 });
    });
  });

  test("a close dated in a month that was closed before posting lands in the first open month", async () => {
    await withRollback(async (tx) => {
      const { staff, batch, lineXl, lineL } = await cyraBatch(tx);
      await receive(tx, batch.id, staff.id, "2026-12-05", [
        { productionBatchItemId: lineXl.id, qtyAccepted: 16 },
        { productionBatchItemId: lineL.id, qtyAccepted: 10 },
      ]);
      setToday("2026-12-20");
      await closeBatchShort(batch.id, "Selesai", staff.id, tx);
      await tx.insert(fiscalPeriods).values({ month: "2026-12-01", status: "closed", closedAt: new Date(), closedByStaffUserId: staff.id });
      setToday("2027-01-03");
      await postAll(tx);
      const close = (await activeJournal(tx, batch.id, "close:1"))!;
      expect(close.entry.sourceDate).toBe("2026-12-20");
      expect(close.entry.entryDate).toBe("2027-01-01");
    });
  });

  test("reopen reverses the close (receipt reversal refused while closed); a return to the tailor reopens first; the next close recomputes", async () => {
    await withRollback(async (tx) => {
      const { staff, batch, xl, lineXl, lineL } = await cyraBatch(tx);
      const { receipt } = await receive(tx, batch.id, staff.id, "2026-12-05", [
        { productionBatchItemId: lineXl.id, qtyAccepted: 10, qtyRejected: 2 },
        { productionBatchItemId: lineL.id, qtyAccepted: 8 },
      ]);
      setToday("2026-12-20");
      await closeBatchShort(batch.id, "", staff.id, tx);
      const F = Math.ceil((POST_COST + 20 * RATE) / 20);
      await expect(reverseGoodsReceipt(receipt.id, staff.id, tx)).rejects.toThrow("Batalkan penutupan");

      // After the close: 2 XL sold, 1 defect released at the final HPP.
      setToday("2026-12-21");
      await createOrder(
        { channelId: "whatsapp", orderDate: "2026-12-21", items: [{ sku: xl.sku, qty: 2, unitPrice: 399_000 }], discountAmount: 0, shippingAmount: 0, status: "to_ship" },
        staff.id,
        tx,
      );
      const released = await disposeDefects(
        { source: { productionBatchItemId: lineXl.id }, qty: 1, disposalType: "donation", proceedsAmount: 0, note: "Hibah", occurredAt: "2026-12-21" },
        staff.id,
        tx,
      );
      expect(released.movement.valueAmount).toBe(-F);
      await postAll(tx);

      setToday("2026-12-22");
      await reopenClosedBatch(batch.id, "Masih ada XL yang datang", staff.id, tx);
      const [reopened] = await tx.select().from(productionBatches).where(eq(productionBatches.id, batch.id));
      expect(reopened).toMatchObject({ receiptStatus: "partially_received", reopenReason: "Masih ada XL yang datang" });
      // The 8 XL still on hand are back at the provisional HPP; the remaining defect too.
      expect(await currentBalanceForSkuLocked(tx, xl.sku)).toEqual({ qty: 8, valueAmount: 8 * H });
      const totals = await getLineDefectTotals({ productionBatchItemId: lineXl.id }, tx);
      expect(totals.rejectedValue - totals.outValue).toBe(H);
      await postAll(tx);
      const reopen = (await activeJournal(tx, batch.id, "reopen:1"))!;
      const close = (await activeJournal(tx, batch.id, "close:1"))!;
      expect(reopen.net("1-1503") + close.net("1-1503")).toBe(0);
      expect(close.net("1-1503")).toBeLessThan(0);
      expect(reopen.net("5-1201") + close.net("5-1201")).toBe(0);
      await expectReconciled(tx, "2026-12-31", batch.id);

      // More XL arrive, then a defect goes back to the tailor on a closed batch: it reopens first.
      await receive(tx, batch.id, staff.id, "2026-12-23", [{ productionBatchItemId: lineXl.id, qtyAccepted: 4 }]);
      setToday("2026-12-24");
      await closeBatchShort(batch.id, "", staff.id, tx);
      const returned = await returnDefectsToSupplier({ source: { productionBatchItemId: lineXl.id }, qty: 1, reason: "Tukar", occurredAt: "2026-12-24" }, staff.id, tx);
      expect(returned.reopened).toBe(true);
      expect(returned.movement.valueAmount).toBe(-H);
      const kinds = await tx.select({ kind: productionBatchClosings.kind, seq: productionBatchClosings.seq }).from(productionBatchClosings).where(eq(productionBatchClosings.productionBatchId, batch.id)).orderBy(asc(productionBatchClosings.seq), asc(productionBatchClosings.kind));
      expect(kinds).toEqual([
        { kind: "close", seq: 1 },
        { kind: "reopen", seq: 1 },
        { kind: "close", seq: 2 },
        { kind: "reopen", seq: 2 },
      ]);
      await postAll(tx);
      expect(await activeJournal(tx, batch.id, "reopen:2")).not.toBeNull();
      const revaluations = await tx.select().from(defectMovements).where(and(eq(defectMovements.productionBatchItemId, lineXl.id), eq(defectMovements.type, "revaluation")));
      expect(revaluations.length).toBeGreaterThan(0);
      await expectReconciled(tx, "2026-12-31", batch.id);
    });
  });
});
