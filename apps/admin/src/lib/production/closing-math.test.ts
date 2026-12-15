import { describe, expect, test } from "vitest";
import { computeClose, computeReopen, sumAmounts, type ClosingCostLine, type ClosingLineInput } from "./closing-math";
import { planDifferenceLabel } from "./plan-difference";

// D30 (docs/plans/suppliers-goods-receipt.md §4.4): the close of a batch costed on delivered pcs and
// its reopen, pure. Cyra Dress Abaya: XL 16 + L 10 planned, jahit 40.000/pcs, pola 60.000 flat.

const MATERIAL = 1_352_000;
const RATE = 40_000;
const POLA = 60_000;
const H = Math.ceil((MATERIAL + 26 * RATE + POLA) / 26);
const COSTS: ClosingCostLine[] = [
  { costType: "variable", unitPrice: RATE, total: 26 * RATE, productId: null },
  { costType: "fixed", unitPrice: POLA, total: POLA, productId: null },
];

function line(sku: string, accepted: number, extra: Partial<ClosingLineInput> = {}): ClosingLineInput {
  return { lineId: `line-${sku}`, sku, productId: "cyra", provisionalUnitCost: H, accepted, held: 0, heldValue: 0, released: 0, defectSold: 0, ...extra };
}

describe("computeClose", () => {
  test("under-delivery (20 of 26): final HPP = total cost of the 20 / 20, same for every SKU; fee on 20 pcs", () => {
    const result = computeClose({
      materialCost: MATERIAL,
      costLines: COSTS,
      lines: [line("XL", 11, { held: 1, heldValue: H }), line("L", 8)],
      onHandBySku: new Map([["XL", 8], ["L", 8]]),
    });
    const F = Math.ceil((MATERIAL + POLA + 20 * RATE) / 20);
    expect(result.deliveredPcs).toBe(20);
    expect(result.feeTotal).toBe(20 * RATE);
    expect(result.totalCost).toBe(MATERIAL + POLA + 20 * RATE);
    expect(result.finalByProduct.get("cyra")).toBe(F);
    const d = F - H;
    const [xl, l] = result.lines;
    // XL: 8 still on hand, 3 sold (shipped or not), 1 defect held.
    expect(xl).toMatchObject({ finalUnitCost: F, deliveredQty: 12, inStockQty: 8, stockAmount: 8 * d, soldAmount: 3 * d, defectAmount: d, releasedAmount: 0 });
    expect(l).toMatchObject({ finalUnitCost: F, deliveredQty: 8, inStockQty: 8, stockAmount: 8 * d, soldAmount: 0 });
    expect(result.adjustmentTotal).toBe(20 * d);
  });

  test("over-delivery (30 of 26): final HPP below the provisional one; the fee follows the 30 pcs", () => {
    const result = computeClose({ materialCost: MATERIAL, costLines: COSTS, lines: [line("XL", 20), line("L", 10)], onHandBySku: new Map([["XL", 20], ["L", 10]]) });
    const F = Math.ceil((MATERIAL + POLA + 30 * RATE) / 30);
    expect(F).toBeLessThan(H);
    expect(result.feeTotal).toBe(30 * RATE);
    expect(result.lines.every((amounts) => amounts.finalUnitCost === F && amounts.soldAmount === 0)).toBe(true);
    expect(result.adjustmentTotal).toBe(30 * (F - H));
  });

  test("released defects are revalued to 6-4103; the SKU's on-hand stock is attributed to the batch first", () => {
    const result = computeClose({
      materialCost: MATERIAL,
      costLines: COSTS,
      lines: [line("XL", 5, { released: 2 })],
      // Other batches' units too: only up to what this line accepted is this batch's.
      onHandBySku: new Map([["XL", 40]]),
    });
    const F = Math.ceil((MATERIAL + POLA + 7 * RATE) / 7);
    expect(result.lines[0]).toMatchObject({ deliveredQty: 7, inStockQty: 5, soldAmount: 0, releasedQty: 2, releasedAmount: 2 * (F - H) });
  });

  test("nothing delivered: no final HPP, no adjustment (the close books the whole WIP as a loss)", () => {
    const result = computeClose({ materialCost: MATERIAL, costLines: COSTS, lines: [line("XL", 0), line("L", 0)], onHandBySku: new Map() });
    expect(result.deliveredPcs).toBe(0);
    expect(result.finalByProduct.size).toBe(0);
    expect(result.adjustmentTotal).toBe(0);
  });

  test("a product-scoped line stays on its product (0047); a scoped fixed line of a product that delivered nothing is spread", () => {
    const result = computeClose({
      materialCost: 1_000_000,
      costLines: [
        { costType: "variable", unitPrice: 10_000, total: 0, productId: "a" },
        { costType: "fixed", unitPrice: 50_000, total: 50_000, productId: "b" },
      ],
      lines: [
        { lineId: "a1", sku: "A", productId: "a", provisionalUnitCost: 0, accepted: 10, held: 0, heldValue: 0, released: 0, defectSold: 0 },
        { lineId: "b1", sku: "B", productId: "b", provisionalUnitCost: 0, accepted: 0, held: 0, heldValue: 0, released: 0, defectSold: 0 },
      ],
      onHandBySku: new Map([["A", 10]]),
    });
    expect(result.finalByProduct.get("a")).toBe(Math.ceil((1_000_000 + 50_000) / 10) + 10_000);
    expect(result.finalByProduct.has("b")).toBe(false);
  });
});

describe("computeReopen", () => {
  test("per line the exact negation of the close in total; only the stock / sold split follows what sold since", () => {
    const close = computeClose({
      materialCost: MATERIAL,
      costLines: COSTS,
      lines: [line("XL", 11, { held: 2, heldValue: 2 * H }), line("L", 8)],
      onHandBySku: new Map([["XL", 8], ["L", 8]]),
    });
    const F = close.finalByProduct.get("cyra")!;
    const d = F - H;
    // Since the close: 3 more XL sold, 1 XL defect released (at F).
    const reopen = computeReopen({
      close: close.lines,
      onHandBySku: new Map([["XL", 5], ["L", 8]]),
      heldNowByLine: new Map([
        ["line-XL", { held: 1, heldValue: F }],
        ["line-L", { held: 0, heldValue: 0 }],
      ]),
    });
    expect(sumAmounts(reopen)).toBe(-close.adjustmentTotal);
    const [xl] = reopen;
    expect(xl).toMatchObject({ inStockQty: 5, stockAmount: -5 * d, soldAmount: -6 * d, heldQty: 1, defectAmount: H - F, releasedQty: 1, releasedAmount: -d });
    for (const [index, amounts] of reopen.entries()) {
      const original = close.lines[index]!;
      expect(amounts.stockAmount + amounts.soldAmount + amounts.defectAmount + amounts.releasedAmount).toBe(
        -(original.stockAmount + original.soldAmount + original.defectAmount + original.releasedAmount),
      );
      expect(amounts.deliveredQty).toBe(amounts.acceptedQty + amounts.heldQty + amounts.releasedQty + amounts.defectSoldQty);
    }
  });
});

// D31 (accounting Keputusan 31): defect pcs sold through a manual order count as "already sold" at the
// close: their difference goes to 5-1101 (soldAmount), never to 6-4103 (releasedAmount).
describe("D31: defects sold through a manual order", () => {
  test("the close puts the sold defects' difference into soldAmount, the released ones' into releasedAmount", () => {
    const close = computeClose({
      materialCost: MATERIAL,
      costLines: COSTS,
      // XL: 10 accepted (8 still on hand), 1 defect held, 2 defects sold, 1 released.
      lines: [line("XL", 10, { held: 1, heldValue: H, defectSold: 2, released: 1 }), line("L", 10)],
      onHandBySku: new Map([["XL", 8], ["L", 10]]),
    });
    expect(close.deliveredPcs).toBe(24);
    const F = close.finalByProduct.get("cyra")!;
    const d = F - H;
    const [xl] = close.lines;
    expect(xl).toMatchObject({ deliveredQty: 14, defectSoldQty: 2, inStockQty: 8, soldAmount: (2 + 2) * d, releasedAmount: 1 * d, defectAmount: F - H, stockAmount: 8 * d });
    expect(xl!.deliveredQty).toBe(xl!.acceptedQty + xl!.heldQty + xl!.releasedQty + xl!.defectSoldQty);
  });

  test("the reopen sends every defect sold at the close or since back through 5-1101, and still negates the close", () => {
    const close = computeClose({
      materialCost: MATERIAL,
      costLines: COSTS,
      lines: [line("XL", 10, { held: 3, heldValue: 3 * H, defectSold: 1 }), line("L", 10)],
      onHandBySku: new Map([["XL", 10], ["L", 10]]),
    });
    const F = close.finalByProduct.get("cyra")!;
    const d = F - H;
    // Since the close: one more XL defect sold (left at F), so 2 held, 2 defects sold.
    const reopen = computeReopen({
      close: close.lines,
      onHandBySku: new Map([["XL", 10], ["L", 10]]),
      heldNowByLine: new Map([
        ["line-XL", { held: 2, heldValue: 2 * F, sold: 2 }],
        ["line-L", { held: 0, heldValue: 0, sold: 0 }],
      ]),
    });
    expect(sumAmounts(reopen)).toBe(-close.adjustmentTotal);
    const [xl] = reopen;
    expect(xl).toMatchObject({ heldQty: 2, defectSoldQty: 2, releasedQty: 0, stockAmount: -10 * d, soldAmount: -2 * d, defectAmount: 2 * (H - F), releasedAmount: 0 });
    expect(xl!.deliveredQty).toBe(xl!.acceptedQty + xl!.heldQty + xl!.releasedQty + xl!.defectSoldQty);
  });

  test("a defect sale cancelled after the close: its close difference comes back through 5-1101, not 6-4103", () => {
    const close = computeClose({
      materialCost: MATERIAL,
      costLines: COSTS,
      lines: [line("XL", 10, { defectSold: 1 }), line("L", 10)],
      onHandBySku: new Map([["XL", 10], ["L", 10]]),
    });
    const F = close.finalByProduct.get("cyra")!;
    const d = F - H;
    // The order was cancelled after the close: the pc is back in defect stock at the provisional value.
    const reopen = computeReopen({
      close: close.lines,
      onHandBySku: new Map([["XL", 10], ["L", 10]]),
      heldNowByLine: new Map([
        ["line-XL", { held: 1, heldValue: H, sold: 0 }],
        ["line-L", { held: 0, heldValue: 0, sold: 0 }],
      ]),
    });
    expect(sumAmounts(reopen)).toBe(-close.adjustmentTotal);
    expect(reopen[0]).toMatchObject({ stockAmount: -10 * d, soldAmount: -d, defectAmount: 0, releasedAmount: 0 });
  });
});

describe("planDifferenceLabel", () => {
  test("info text only", () => {
    expect(planDifferenceLabel(16, 20)).toBe("lebih 4 pcs dari rencana");
    expect(planDifferenceLabel(16, 12)).toBe("kurang 4 pcs");
    expect(planDifferenceLabel(16, 16)).toBeNull();
  });
});
