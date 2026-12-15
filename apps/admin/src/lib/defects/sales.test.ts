import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runPosting, type Database as LedgerDatabase } from "@ammari/accounting/runner";
import {
  costComponents,
  defectMovements,
  journalEntries,
  journalLines,
  orderItems,
  productionBatchClosingLines,
  productionBatchClosings,
  productionBatchItems,
  productVariants,
  suppliers,
  tiktokStockOutbox,
} from "@ammari/db/schema";
import { sellableQtySql } from "@ammari/db/stock-availability";
import { qualifiedColumn } from "@ammari/db/sql-helpers";
import { insertProductVariant, insertStaffUser, insertVariantForProduct } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { createOrder, transitionOrderStatus, updateOrderItems, DEFECT_LINE_NO_RETURN_MESSAGE } from "@ammari/commerce/orders";
import { currentBalanceForSkuLocked } from "@ammari/commerce/stock";
import { loadTikTokTargetInputs, tiktokTargetFor } from "@ammari/commerce/tiktok";
import { ActionError, FieldError } from "@/lib/errors";
import { disposeDefects, reverseDefectMovement, AUCTION_RETIRED_MESSAGE } from "@/lib/defects/dispositions";
import { getDefectBalance, getDefectDispositionsByBatchLine, getLineDefectTotals, listDefectMovementsForBatch, listSellableDefectSkus } from "@/lib/defects/queries";
import { recordFabricPurchase } from "@/lib/inventory/fabric-stock";
import { createDraft, postBatch } from "@/lib/production/queries";
import { closeBatchShort, getBatchQuantitiesByLine, postGoodsReceiptForBatch } from "@/lib/receipts/production";
import { getReconciliation } from "@/lib/accounting/reconciliation";
import { reopenClosedBatch } from "@/lib/production/closing";
import { createOrderWithManualPayment, getManualPaymentState } from "@/lib/orders/manual-payment";
import { getDefectSalesSummary } from "@/lib/overview/queries";

// D31 (accounting-decisions.md Keputusan 31, docs/plans/suppliers-goods-receipt.md D31) through the real
// write paths and the posting runner: a manual order's "Stok cacat" line draws from defect stock only
// (never sellable stock, never the storefront or the TikTok push), refuses more than is on hand and a
// missing condition note, is never returned, goes back to defect stock on a cancel before shipping, is
// booked D1 + S3 (4-1106 revenue, HPP at the carried value), and counts as "already sold" at a D-30
// batch close. Lelang is gone for new releases. The clock is faked (December 2026); every test rolls back.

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

const FABRIC = 1_300_000;
const RATE = 40_000;
const H = Math.ceil((FABRIC + 13 * RATE) / 13);
const NOTE = "jahitan lengan lepas";

/** A delivered-costing batch: XL 13 planned; 9 received good, 3 defective (12 delivered; provisional HPP H). */
async function batchWithDefects(tx: TestTx) {
  setToday("2026-12-02");
  const staff = await insertStaffUser(tx);
  const { fabric, color, variant: xl } = await insertProductVariant(tx);
  const { variant: l } = await insertVariantForProduct(tx, fabric.id, color.id, {}, "L");
  const [tailor] = await tx.insert(suppliers).values({ name: `Uji Penjahit D31 ${randomUUID().slice(0, 8)}` }).returning();
  const [sewing] = await tx.insert(costComponents).values({ name: `Ongkos jahit ${randomUUID().slice(0, 8)}`, unit: "pcs", costType: "variable" }).returning();
  await recordFabricPurchase({ fabricId: fabric.id, qty: 10, totalAmountPaid: FABRIC, purchasedAt: "2026-09-01" }, null, tx);
  const draft = await createDraft(
    {
      fabricId: fabric.id,
      producedAt: "2026-12-02",
      fabricYards: 10,
      fabricUsages: [{ fabricColorId: null, yards: 10 }],
      lines: [{ sku: xl.sku, qty: 13 }],
      extraCosts: [{ costComponentId: sewing!.id, unitPrice: RATE, supplierId: tailor!.id }],
    },
    staff.id,
    tx,
  );
  await postBatch(draft.id, staff.id, tx);
  const [line] = await tx.select().from(productionBatchItems).where(eq(productionBatchItems.productionBatchId, draft.id));
  expect(line!.unitCostAmount).toBe(H);
  setToday("2026-12-05");
  await postGoodsReceiptForBatch({ batchId: draft.id, receivedAt: "2026-12-05", lines: [{ productionBatchItemId: line!.id, qtyAccepted: 9, qtyRejected: 3 }] }, staff.id, tx);
  setToday("2026-12-16");
  return { staff, batch: draft, line: line!, xl, l };
}

function defectOrder(tx: TestTx, staffId: string, items: Parameters<typeof createOrder>[0]["items"], overrides: Partial<Parameters<typeof createOrder>[0]> = {}) {
  return createOrder(
    { channelId: "whatsapp", orderDate: "2026-12-16", items, discountAmount: 0, shippingAmount: 15_000, status: "to_ship", ...overrides },
    staffId,
    tx,
  );
}

async function activeJournal(tx: TestTx, sourceId: string, sourceEvent: string) {
  const [entry] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.sourceId, sourceId), eq(journalEntries.sourceEvent, sourceEvent), eq(journalEntries.kind, "system"), sql`${journalEntries.reversedByEntryId} is null`));
  if (!entry) return null;
  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entry.id)).orderBy(asc(journalLines.lineNo));
  return { entry, net: (code: string) => lines.filter((row) => row.accountCode === code).reduce((sum, row) => sum + row.debit - row.credit, 0) };
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal");
}

describe("a Stok cacat line draws from defect stock only", () => {
  test("the sale leaves defect stock at the carried value, sellable stock untouched; booked D1 then S3 on 4-1106", async () => {
    await withRollback(async (tx) => {
      const { staff, line, xl } = await batchWithDefects(tx);
      expect(await listSellableDefectSkus(tx)).toContainEqual(expect.objectContaining({ sku: xl.sku, qty: 3 }));
      const order = await defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 2, unitPrice: 150_000, stockSource: "defect", conditionNote: `  ${NOTE} ` }]);

      expect(await currentBalanceForSkuLocked(tx, xl.sku)).toEqual({ qty: 9, valueAmount: 9 * H });
      expect(await getDefectBalance({ kind: "sku", sku: xl.sku }, tx)).toEqual({ qty: 1, valueAmount: H });
      const [item] = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      expect(item).toMatchObject({ stockSource: "defect", conditionNote: NOTE, unitCost: H, listUnitPrice: null });
      const sales = await tx.select().from(defectMovements).where(eq(defectMovements.orderItemId, item!.id));
      expect(sales).toEqual([expect.objectContaining({ type: "sale", qty: -2, valueAmount: -2 * H, productionBatchItemId: line.id, occurredAt: "2026-12-16" })]);
      // The sale is not a settlement: the batch's delivered pcs (the fee base) do not change.
      expect((await getBatchQuantitiesByLine(line.productionBatchId, tx)).get(line.id)?.settled).toBe(12);
      expect((await getDefectDispositionsByBatchLine([line.id], tx)).get(line.id)).toMatchObject({ held: 1, sold: 2, released: 0 });
      // Beranda's sales breakdown: "Penjualan barang cacat" as its own line (amount with finance.view_profit only).
      const december = { start: new Date("2026-11-30T17:00:00Z"), end: new Date("2026-12-31T17:00:00Z") };
      expect(await getDefectSalesSummary(december, { canViewProfit: true }, tx)).toMatchObject({ pcs: 2, amount: 300_000 });
      expect((await getDefectSalesSummary(december, { canViewProfit: false }, tx))?.amount).toBeNull();
      const history = await listDefectMovementsForBatch(line.productionBatchId, tx);
      expect(history.find((row) => row.type === "sale")).toMatchObject({ orderId: order.id, orderNo: order.orderNo });

      await postAll(tx);
      const d1 = (await activeJournal(tx, sales[0]!.id, "sale"))!;
      expect(d1.net("1-1505")).toBe(2 * H);
      expect(d1.net("1-1506")).toBe(-2 * H);

      setToday("2026-12-17");
      await transitionOrderStatus(order.id, "shipped", staff.id, tx);
      await postAll(tx);
      const s3 = (await activeJournal(tx, order.id, "recognised"))!;
      expect(s3.net("4-1106")).toBe(-300_000);
      expect(s3.net("4-1105")).toBe(0);
      expect(s3.net("5-1101")).toBe(2 * H);
      expect(s3.net("1-1505")).toBe(-2 * H);
      expect(s3.entry.ruleVersion).toBe(3);

      const report = await getReconciliation("2026-12-31", tx);
      for (const row of report.stockAccounts) expect(row.difference, row.accountCode).toBe(0);
    });
  });

  test("refuses more than the defect stock on hand, a missing or short condition note, a marketplace channel; writes nothing", async () => {
    await withRollback(async (tx) => {
      const { staff, xl } = await batchWithDefects(tx);
      const over = await rejection(defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 4, unitPrice: 100_000, stockSource: "defect", conditionNote: NOTE }]));
      expect(over).toBeInstanceOf(FieldError);
      expect(over.message).toMatch(/Stok cacat SKU .* tidak cukup \(tersisa 3\)/);
      // Sellable stock (9) never tops up a defect line.
      expect(await getDefectBalance({ kind: "sku", sku: xl.sku }, tx)).toEqual({ qty: 3, valueAmount: 3 * H });

      expect(await rejection(defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 100_000, stockSource: "defect" }]))).toBeInstanceOf(FieldError);
      expect((await rejection(defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 100_000, stockSource: "defect", conditionNote: " ab " }]))).message).toMatch(/Catatan kondisi/);
      expect((await rejection(defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 100_000, stockSource: "defect", conditionNote: "x".repeat(201) }]))).message).toMatch(/maksimal 200/);
      expect(
        (await rejection(defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 100_000, stockSource: "defect", conditionNote: NOTE }], { channelId: "shopee", channelOrderNo: "SHP-1" }))).message,
      ).toMatch(/hanya bisa dijual lewat pesanan manual/);
      expect((await rejection(defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 100_000, conditionNote: NOTE }]))).message).toMatch(/hanya untuk barang dari stok cacat/);
      const none = await tx.select().from(defectMovements).where(eq(defectMovements.type, "sale"));
      expect(none.filter((row) => row.sku === xl.sku)).toHaveLength(0);
    });
  });

  test("the storefront availability and the TikTok push target read sellable stock only; a defect sale queues no TikTok push", async () => {
    await withRollback(async (tx) => {
      const { staff, xl, l } = await batchWithDefects(tx);
      // XL: 9 sellable and 3 defect; L: nothing.
      const sellable = async (sku: string) => {
        const [row] = await tx
          .select({ qty: sellableQtySql(qualifiedColumn(productVariants, productVariants.sku)) })
          .from(productVariants)
          .where(eq(productVariants.sku, sku));
        return Number(row!.qty);
      };
      expect(await sellable(xl.sku)).toBe(9);
      expect(await sellable(l.sku)).toBe(0);
      const inputs = await loadTikTokTargetInputs(tx, [xl.sku]);
      expect(inputs.physical.get(xl.sku)).toBe(9);
      expect(tiktokTargetFor(inputs, xl.sku)).toMatchObject({ kind: "push", quantity: 9 });

      const outboxBefore = await tx.select().from(tiktokStockOutbox).where(eq(tiktokStockOutbox.variantSku, xl.sku));
      await defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 3, unitPrice: 100_000, stockSource: "defect", conditionNote: NOTE }]);
      const outboxAfter = await tx.select().from(tiktokStockOutbox).where(eq(tiktokStockOutbox.variantSku, xl.sku));
      expect(outboxAfter).toHaveLength(outboxBefore.length);
      expect(await sellable(xl.sku)).toBe(9);
      expect((await loadTikTokTargetInputs(tx, [xl.sku])).physical.get(xl.sku)).toBe(9);
    });
  });
});

describe("payment of an order of defect lines only", () => {
  test("the order form records its payment (the 0053 guard counts a defect sale as stock that left); S6 posts it", async () => {
    await withRollback(async (tx) => {
      const { staff, xl } = await batchWithDefects(tx);
      const order = await createOrderWithManualPayment(
        { channelId: "offline", orderDate: "2026-12-16", items: [{ sku: xl.sku, qty: 1, unitPrice: 120_000, stockSource: "defect", conditionNote: NOTE }], discountAmount: 0, shippingAmount: 0, status: "to_ship" },
        { method: "cash", cashAccountCode: "1-1101", paidOn: "2026-12-16" },
        staff.id,
        tx,
      );
      const state = await getManualPaymentState({ id: order.id, channelId: "offline", status: "to_ship", isCheckout: false }, tx);
      expect(state).toMatchObject({ required: true, payment: expect.objectContaining({ method: "cash", cashAccountCode: "1-1101" }) });
      await postAll(tx);
      const s6 = (await activeJournal(tx, order.id, "collected"))!;
      expect(s6.net("1-1101")).toBe(120_000);
      expect(s6.net("2-1201")).toBe(-120_000);
    });
  });
});

describe("cancel, return and edit of an order with defect lines", () => {
  test("a cancel before recognition puts the units back in defect stock at exactly the value they left at; the books net to zero", async () => {
    await withRollback(async (tx) => {
      const { staff, xl } = await batchWithDefects(tx);
      const order = await defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 2, unitPrice: 150_000, stockSource: "defect", conditionNote: NOTE }]);
      await postAll(tx);
      await transitionOrderStatus(order.id, "cancelled", staff.id, tx);
      expect(await getDefectBalance({ kind: "sku", sku: xl.sku }, tx)).toEqual({ qty: 3, valueAmount: 3 * H });
      const [item] = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      const rows = await tx.select().from(defectMovements).where(eq(defectMovements.orderItemId, item!.id)).orderBy(asc(defectMovements.createdAt));
      expect(rows.map((row) => [row.type, row.qty, row.valueAmount])).toEqual([
        ["sale", -2, -2 * H],
        ["reversal", 2, 2 * H],
      ]);
      expect(rows[0]!.reversedAt).not.toBeNull();
      await postAll(tx);
      const cancel = (await activeJournal(tx, rows[1]!.id, "sale"))!;
      expect(cancel.net("1-1506")).toBe(2 * H);
      expect(cancel.net("1-1505")).toBe(-2 * H);
      expect(await activeJournal(tx, order.id, "recognised")).toBeNull();
    });
  });

  test("a return (or exchange) of an order with a defect line is refused on the server; editing its lines too", async () => {
    await withRollback(async (tx) => {
      const { staff, xl } = await batchWithDefects(tx);
      const order = await defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 150_000, stockSource: "defect", conditionNote: NOTE }]);
      await transitionOrderStatus(order.id, "shipped", staff.id, tx);
      const refused = await rejection(transitionOrderStatus(order.id, "returned", staff.id, tx));
      expect(refused).toBeInstanceOf(ActionError);
      expect(refused.message).toBe(DEFECT_LINE_NO_RETURN_MESSAGE);
      expect(await getDefectBalance({ kind: "sku", sku: xl.sku }, tx)).toEqual({ qty: 2, valueAmount: 2 * H });

      const waiting = await defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 150_000, stockSource: "defect", conditionNote: NOTE }], { status: "awaiting_payment" });
      expect(await rejection(updateOrderItems(waiting.id, [{ sku: xl.sku, qty: 1, unitPrice: 1 }], staff.id, tx))).toBeInstanceOf(ActionError);
    });
  });

  test("a sale row is never reversed from the defect pages, only through its order", async () => {
    await withRollback(async (tx) => {
      const { staff, xl } = await batchWithDefects(tx);
      const order = await defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 1, unitPrice: 150_000, stockSource: "defect", conditionNote: NOTE }]);
      const [item] = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      const [sale] = await tx.select().from(defectMovements).where(eq(defectMovements.orderItemId, item!.id));
      expect((await rejection(reverseDefectMovement(sale!.id, staff.id, tx))).message).toMatch(/pembatalan pesanannya/);
    });
  });
});

describe("releases after D31", () => {
  test("Lelang is refused for a new release; Hibah still works; an earlier Lelang row stays reversible", async () => {
    await withRollback(async (tx) => {
      const { staff, line, xl } = await batchWithDefects(tx);
      const source = { productionBatchItemId: line.id };
      const auction = await rejection(disposeDefects({ source, qty: 1, disposalType: "auction", proceedsAmount: 50_000, note: "lelang", occurredAt: "2026-12-16" }, staff.id, tx));
      expect(auction.message).toBe(AUCTION_RETIRED_MESSAGE);
      await disposeDefects({ source, qty: 1, disposalType: "donation", proceedsAmount: 0, note: "zakat", occurredAt: "2026-12-16" }, staff.id, tx);
      // A Lelang written before D31 (as the previous release did).
      const totals = await getLineDefectTotals(source, tx);
      const [earlier] = await tx
        .insert(defectMovements)
        .values({
          itemKind: "sku",
          sku: xl.sku,
          type: "dispose",
          qty: -1,
          valueAmount: -Math.round((totals.rejectedValue - totals.outValue) / 2),
          productionBatchItemId: line.id,
          disposalType: "auction",
          proceedsAmount: 40_000,
          occurredAt: "2026-12-10",
          note: "lelang lama",
          createdByStaffUserId: staff.id,
        })
        .returning();
      await reverseDefectMovement(earlier!.id, staff.id, tx);
      expect((await getDefectBalance({ kind: "sku", sku: xl.sku }, tx)).qty).toBe(2);
    });
  });
});

describe("D-30 batch close with defects sold through a manual order", () => {
  test("the sold defects count as already sold (5-1101); the reopen negates the close; the books reconcile", async () => {
    await withRollback(async (tx) => {
      const { staff, batch, line, xl } = await batchWithDefects(tx);
      await defectOrder(tx, staff.id, [{ sku: xl.sku, qty: 2, unitPrice: 150_000, stockSource: "defect", conditionNote: NOTE }]);
      await postAll(tx);

      setToday("2026-12-20");
      await closeBatchShort(batch.id, "", staff.id, tx);
      const [closing] = await tx.select().from(productionBatchClosings).where(eq(productionBatchClosings.productionBatchId, batch.id));
      const [closeLine] = await tx.select().from(productionBatchClosingLines).where(eq(productionBatchClosingLines.closingId, closing!.id));
      const F = Math.ceil((FABRIC + 12 * RATE) / 12);
      const d = closeLine!.finalUnitCost - closeLine!.provisionalUnitCost;
      expect(closeLine).toMatchObject({ deliveredQty: 12, acceptedQty: 9, heldQty: 1, releasedQty: 0, defectSoldQty: 2, inStockQty: 9, releasedAmount: 0 });
      expect(d).not.toBe(0);
      expect(closeLine!.soldAmount).toBe(2 * d);
      expect(closeLine!.finalUnitCost).toBe(F);
      await postAll(tx);
      const close = (await activeJournal(tx, batch.id, "close:1"))!;
      expect(close.net("5-1101")).toBe(2 * d);
      expect(close.net("6-4103")).toBe(0);
      let report = await getReconciliation("2026-12-31", tx);
      for (const row of report.stockAccounts) expect(row.difference, row.accountCode).toBe(0);

      await reopenClosedBatch(batch.id, "Salah hitung", staff.id, tx);
      await postAll(tx);
      report = await getReconciliation("2026-12-31", tx);
      for (const row of report.stockAccounts) expect(row.difference, row.accountCode).toBe(0);
      expect((await getDefectDispositionsByBatchLine([line.id], tx)).get(line.id)).toMatchObject({ held: 1, sold: 2 });
    });
  });
});
