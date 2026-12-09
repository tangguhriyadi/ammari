import { describe, expect, test } from "vitest";
import { planEvent } from "../src/plan";
import {
  batchWipAsOf,
  closingResidual,
  perPcsFeeRates,
  productionChainEvents,
  productionChainRule,
  type ProductionBatchSnapshot,
  type ProductionClosingSnapshot,
  type ProductionDefectReturnSnapshot,
  type ProductionPaymentSnapshot,
  type ProductionReceiptItemSnapshot,
} from "../src/rules/production";
import type { PostingEvent, PostingOutcome } from "../src/rules/types";
import { defaultContext } from "./context";

// D-30 (docs/plans/suppliers-goods-receipt.md §4.4, accounting-decisions.md Keputusan 30): a
// 'delivered' batch. The per-pcs fee is accrued per delivered pcs (defects included, a defect
// returned to the tailor taken back out), so 2-1102 = delivered × rate − paid after every step; R3
// never posts; "Tutup batch" books its recorded revaluation plus the WIP rest; a reopen reverses it.

const TAILOR = "00000000-0000-4000-8000-0000000000bb";
const CYRA = "product-cyra";
const at = (iso: string) => new Date(iso);

// Cyra Dress Abaya: XL 16 + L 10 planned (26). Jahit 40.000/pcs by the tailor (variable), pola
// 60.000 flat without a payee (fixed). Provisional HPP = ceil(total planned cost / 26).
const FABRIC = 1_300_000;
const ACCESSORY = 52_000;
const RATE = 40_000;
const POLA = 60_000;
const PLANNED = 26;
const H = Math.ceil((FABRIC + ACCESSORY + PLANNED * RATE + POLA) / PLANNED);
const POST_COST = FABRIC + ACCESSORY + POLA;

function batchOf(overrides: Partial<ProductionBatchSnapshot> = {}): ProductionBatchSnapshot {
  return {
    id: "batch-cyra",
    batchNo: "PRD-202612-004",
    status: "posted",
    postedAt: at("2026-12-02T03:00:00Z"),
    receiptStatus: "partially_received",
    closedAt: null,
    fabricConsumed: FABRIC,
    accessoryConsumed: ACCESSORY,
    costLines: [
      { supplierId: TAILOR, supplierName: "Penjahit Bu Ani", total: PLANNED * RATE, costType: "variable", unitPrice: RATE, productId: null },
      { supplierId: null, supplierName: null, total: POLA, costType: "fixed", unitPrice: POLA, productId: null },
    ],
    legacyStock: [],
    receiptItems: [],
    payments: [],
    defectReturns: [],
    costingMethod: "delivered",
    closings: [],
    ...overrides,
  };
}

function receipt(id: string, receivedAt: string, sku: string, accepted: number, rejected = 0): ProductionReceiptItemSnapshot {
  return {
    id,
    receiptNo: `GR-${id}`,
    kind: "receipt",
    receivedAt,
    createdAt: at(`${receivedAt}T04:00:00Z`),
    reversesItemId: null,
    sku,
    productId: CYRA,
    qtyAccepted: accepted,
    qtyRejected: rejected,
    acceptedValue: accepted === 0 ? null : accepted * H,
    rejectValue: rejected === 0 ? null : rejected * H,
  };
}

function returnOut(id: string, occurredAt: string, qty: number): ProductionDefectReturnSnapshot {
  return { id, type: "return_out", reversesMovementId: null, occurredAt, createdAt: at(`${occurredAt}T05:00:00Z`), valueAmount: -qty * H, qty: -qty, sku: "CYRA-XL", productId: CYRA };
}

function payment(id: string, paidAt: string, amount: number): ProductionPaymentSnapshot {
  return { id, paymentNo: `BYR-${id}`, supplierId: TAILOR, supplierName: "Penjahit Bu Ani", paidAt, createdAt: at(`${paidAt}T05:00:00Z`), amount, method: "transfer", paidFrom: "bank", voidedAt: null };
}

function closing(id: string, kind: "close" | "reopen", seq: number, closedOn: string, lines: ProductionClosingSnapshot["lines"], reversesClosingId: string | null = null): ProductionClosingSnapshot {
  return { id, kind, seq, reversesClosingId, closedOn, createdAt: at(`${closedOn}T08:00:00Z`), lines };
}

const run = (batch: ProductionBatchSnapshot) => productionChainEvents(batch, defaultContext());

function find(events: PostingEvent[], sourceEvent: string, sourceId = "batch-cyra"): PostingEvent {
  const event = events.find((candidate) => candidate.key.sourceId === sourceId && candidate.key.sourceEvent === sourceEvent);
  if (!event) throw new Error(`no event ${sourceId}/${sourceEvent}`);
  return event;
}

function journal(outcome: PostingOutcome) {
  if (outcome.kind !== "journal") throw new Error(`expected a journal, got ${JSON.stringify(outcome)}`);
  return outcome;
}

/** Σ (credit − debit) on an account across every journal the batch produces (as if all posted). */
function balance(events: PostingEvent[], account: string, creditPositive = true): number {
  let total = 0;
  for (const event of events) {
    if (event.outcome.kind !== "journal") continue;
    for (const line of event.outcome.lines) if (line.accountCode === account) total += creditPositive ? line.credit - line.debit : line.debit - line.credit;
  }
  return total;
}

function expectBalanced(events: PostingEvent[]) {
  for (const event of events) {
    if (event.outcome.kind !== "journal") continue;
    const debit = event.outcome.lines.reduce((sum, line) => sum + line.debit, 0);
    const credit = event.outcome.lines.reduce((sum, line) => sum + line.credit, 0);
    expect(debit, `${event.key.sourceEvent} balanced`).toBe(credit);
    expect(planEvent(event, productionChainRule.ruleVersion, defaultContext()).kind, `${event.key.sourceEvent} valid`).toBe("journal");
  }
}

describe("D-30 per-pcs fee rates", () => {
  test("variable lines for every product or this product, per payee; nothing for a planned batch", () => {
    const batch = batchOf({
      costLines: [
        ...batchOf().costLines,
        { supplierId: TAILOR, supplierName: "Penjahit Bu Ani", total: 50_000, costType: "variable", unitPrice: 5_000, productId: CYRA },
        { supplierId: TAILOR, supplierName: "Penjahit Bu Ani", total: 30_000, costType: "variable", unitPrice: 3_000, productId: "other" },
      ],
    });
    expect(perPcsFeeRates(batch, CYRA)).toEqual([{ supplierId: TAILOR, amount: RATE + 5_000 }]);
    expect(perPcsFeeRates(batch, "other")).toEqual([{ supplierId: TAILOR, amount: RATE + 3_000 }]);
    expect(perPcsFeeRates(batchOf({ costingMethod: "planned" }), CYRA)).toEqual([]);
  });
});

describe("D-30 R1 and R2: the fee follows delivered pcs", () => {
  test("R1 accrues only the fixed line; no 2-1102 at posting", () => {
    const r1 = journal(find(run(batchOf()), "posted").outcome);
    expect(r1.lines.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
      ["1-1503", POST_COST, 0],
      ["1-1501", 0, FABRIC],
      ["1-1502", 0, ACCESSORY],
      ["2-1103", 0, POLA],
    ]);
  });

  test("a receipt books its pcs at the provisional HPP and accrues (good + defect) × rate to 2-1102", () => {
    const events = run(batchOf({ receiptItems: [receipt("xl1", "2026-12-05", "CYRA-XL", 11, 1)] }));
    const r2 = journal(find(events, "received", "xl1").outcome);
    expect(r2.lines.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
      ["1-1504", 11 * H, 0],
      ["1-1506", H, 0],
      ["1-1503", 0, 12 * H - 12 * RATE],
      ["2-1102", 0, 12 * RATE],
    ]);
    expect(r2.lines.find((line) => line.accountCode === "2-1102")?.supplierId).toBe(TAILOR);
    expectBalanced(events);
  });

  test("over-delivery (30 of 26) and a defect returned to the tailor: 2-1102 = delivered × rate − paid after every step", () => {
    const steps: Partial<ProductionBatchSnapshot>[] = [];
    const receipts = [receipt("xl1", "2026-12-05", "CYRA-XL", 11, 1), receipt("l1", "2026-12-06", "CYRA-L", 10), receipt("xl2", "2026-12-12", "CYRA-XL", 8)];
    const payments = [payment("dp", "2026-12-03", 300_000), payment("p2", "2026-12-08", 500_000)];
    const returns = [returnOut("ret", "2026-12-10", 1)];
    steps.push({ payments: payments.slice(0, 1) });
    steps.push({ payments: payments.slice(0, 1), receiptItems: receipts.slice(0, 1) });
    steps.push({ payments: payments.slice(0, 1), receiptItems: receipts.slice(0, 2) });
    steps.push({ payments, receiptItems: receipts.slice(0, 2) });
    steps.push({ payments, receiptItems: receipts.slice(0, 2), defectReturns: returns });
    steps.push({ payments, receiptItems: receipts, defectReturns: returns });
    const delivered = [0, 12, 22, 22, 21, 29];
    const paid = [300_000, 300_000, 300_000, 800_000, 800_000, 800_000];
    steps.forEach((step, index) => {
      const events = run(batchOf(step));
      expectBalanced(events);
      const owed = delivered[index]! * RATE - paid[index]!;
      // Paid ahead of what was delivered sits in 1-1601 while the batch runs.
      expect(balance(events, "2-1102"), `step ${index} utang`).toBe(Math.max(owed, 0));
      expect(balance(events, "1-1601", false), `step ${index} uang muka`).toBe(Math.max(-owed, 0));
    });
  });

  test("R3 never posts for a delivered batch, even when every planned pcs arrived", () => {
    const events = run(batchOf({ receiptStatus: "received", receiptItems: [receipt("xl1", "2026-12-05", "CYRA-XL", 16), receipt("l1", "2026-12-06", "CYRA-L", 10)] }));
    expect(find(events, "wip_close").outcome.kind).toBe("none");
    // Nothing ended: WIP still holds the rounding of the provisional HPP.
    expect(batchWipAsOf(batchOf({ receiptItems: [receipt("xl1", "2026-12-05", "CYRA-XL", 16), receipt("l1", "2026-12-06", "CYRA-L", 10)] }), "2026-12-31")).toBe(POST_COST + PLANNED * RATE - PLANNED * H);
  });

  test("planned batches keep their R1 (all lines at posting) and their rule version", () => {
    const events = productionChainEvents(batchOf({ costingMethod: "planned" }), defaultContext());
    const r1 = journal(find(events, "posted").outcome);
    expect(r1.lines.find((line) => line.accountCode === "2-1102")?.credit).toBe(PLANNED * RATE);
    expect(events.every((event) => event.ruleVersion === 3)).toBe(true);
  });
});

describe("D-30 close and reopen", () => {
  // Under-delivery: XL 12 (11 good + 1 defect) and L 8, i.e. 20 of 26. Final HPP over 20 pcs.
  const receipts = [receipt("xl1", "2026-12-05", "CYRA-XL", 11, 1), receipt("l1", "2026-12-06", "CYRA-L", 8)];
  const DELIVERED = 20;
  const F = Math.ceil((POST_COST + DELIVERED * RATE) / DELIVERED);
  const d = F - H;
  // XL: 11 accepted, 6 still on hand, 5 sold (sold-not-shipped counts as sold); 1 defect held.
  // L: 8 accepted, all on hand.
  const closeLines: ProductionClosingSnapshot["lines"] = [
    { sku: "CYRA-L", deliveredQty: 8, stockAmount: 8 * d, soldAmount: 0, defectAmount: 0, releasedAmount: 0 },
    { sku: "CYRA-XL", deliveredQty: 12, stockAmount: 6 * d, soldAmount: 5 * d, defectAmount: d, releasedAmount: 0 },
  ];
  const close = closing("c1", "close", 1, "2026-12-20", closeLines);
  const paid = [payment("p1", "2026-12-08", 900_000)];

  test("one journal: stock and defects to the final HPP, sold to 5-1101, WIP to zero, the rest to 5-1201; no 6-4102", () => {
    const batch = batchOf({ receiptItems: receipts, receiptStatus: "closed", closedAt: at("2026-12-20T08:00:00Z"), payments: paid, closings: [close] });
    const events = run(batch);
    expectBalanced(events);
    const journalLines = journal(find(events, "close:1").outcome).lines;
    const net = (account: string) => journalLines.filter((line) => line.accountCode === account).reduce((sum, line) => sum + line.debit - line.credit, 0);
    const wip = POST_COST + DELIVERED * RATE - DELIVERED * H;
    expect(net("1-1504")).toBe(14 * d);
    expect(net("1-1506")).toBe(d);
    expect(net("5-1101")).toBe(5 * d);
    expect(net("1-1503")).toBe(-wip);
    expect(net("5-1201")).toBe(wip - DELIVERED * d);
    expect(net("5-1201")).toBe(POST_COST + DELIVERED * RATE - DELIVERED * F);
    expect(net("6-4102")).toBe(0);
    expect(closingResidual(batch, close)).toBe(net("5-1201"));
    // Overpaid against 20 delivered pcs: 1-1601 becomes 1-1402 Piutang klaim once production ended.
    expect(net("1-1601")).toBe(-(900_000 - DELIVERED * RATE));
    expect(net("1-1402")).toBe(900_000 - DELIVERED * RATE);
    expect(batchWipAsOf(batch, "2026-12-19")).toBe(wip);
    expect(batchWipAsOf(batch, "2026-12-20")).toBe(0);
    expect(find(events, "close:1").sourceDate).toBe("2026-12-20");
  });

  test("nothing delivered: the whole WIP is a loss (6-4102)", () => {
    const empty = closing("c0", "close", 1, "2026-12-20", []);
    const events = run(batchOf({ receiptStatus: "closed", closings: [empty] }));
    const lines = journal(find(events, "close:1").outcome).lines;
    expect(lines.find((line) => line.accountCode === "6-4102")?.debit).toBe(POST_COST);
    expect(lines.find((line) => line.accountCode === "1-1503")?.credit).toBe(POST_COST);
  });

  test("a reopen reverses the close: WIP back, its own split of stock vs sold, the rest negated; needs the close's journal", () => {
    // Between close and reopen 2 more XL were sold: only 4 still on hand, so 2 × d more goes through 5-1101.
    const reopenLines: ProductionClosingSnapshot["lines"] = [
      { sku: "CYRA-L", deliveredQty: 8, stockAmount: -8 * d, soldAmount: 0, defectAmount: 0, releasedAmount: 0 },
      { sku: "CYRA-XL", deliveredQty: 12, stockAmount: -4 * d, soldAmount: -7 * d, defectAmount: -d, releasedAmount: 0 },
    ];
    const reopen = closing("r1", "reopen", 1, "2026-12-22", reopenLines, "c1");
    const batch = batchOf({ receiptItems: receipts, payments: paid, closings: [close, reopen] });
    const events = run(batch);
    expectBalanced(events);
    const event = find(events, "reopen:1");
    expect(event.requiresActiveJournalFor).toEqual({ sourceType: "production_batch", sourceId: "batch-cyra", sourceEvent: "close:1" });
    const lines = journal(event.outcome).lines;
    const net = (account: string) => lines.filter((line) => line.accountCode === account).reduce((sum, line) => sum + line.debit - line.credit, 0);
    const wip = POST_COST + DELIVERED * RATE - DELIVERED * H;
    expect(net("1-1503")).toBe(wip);
    expect(net("1-1504")).toBe(-12 * d);
    expect(net("5-1101")).toBe(-7 * d);
    expect(net("1-1506")).toBe(-d);
    expect(net("5-1201")).toBe(DELIVERED * d - wip);
    // Production running again: the claim goes back to uang muka.
    expect(net("1-1402")).toBe(-(900_000 - DELIVERED * RATE));
    expect(batchWipAsOf(batch, "2026-12-21")).toBe(0);
    expect(batchWipAsOf(batch, "2026-12-22")).toBe(wip);
    // Every account the pair touched nets to zero except the 1-1504 / 5-1101 split.
    expect(balance(events, "1-1503", false)).toBe(wip);
    // 1-1504: 19 pcs at H, +14d at the close, −12d at the reopen; the 2 pcs sold in between keep
    // their 2d in 5-1101 (5d − 7d). Together exactly the provisional value of what was received.
    expect(balance(events, "1-1504", false)).toBe(19 * H + 2 * d);
    expect(balance(events, "5-1101", false)).toBe(-2 * d);
    expect(balance(events, "1-1506", false)).toBe(H);
  });
});
