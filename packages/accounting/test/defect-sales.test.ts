import { describe, expect, test } from "vitest";
import { planEvent } from "../src/plan";
import {
  SALES_RULE_VERSION,
  SALES_RULE_VERSION_WITHOUT_DEFECTS,
  UNMAPPED_DEFECT_SALES_ISSUE,
  salesEvents,
  type OrderDefectMovementSnapshot,
  type OrderSnapshot,
} from "../src/rules/sales";
import { orderAccountMovements } from "../src/sales-balances";
import type { PostingEvent, PostingOutcome } from "../src/rules/types";
import { defaultContext } from "./context";

// D-31 (accounting-decisions.md Keputusan 31): defect goods sold through a manual order. A "Stok cacat"
// line leaves defect stock at its carried value (D1: Dr 1-1505 / Cr 1-1506); at shipping (S3) its
// subtotal is revenue on the account mapped by `revenue.defect_goods` (4-1106), and its carried value is
// HPP (5-1101) out of 1-1505 with the order's sellable HPP. A cancel before shipping puts the units back
// at exactly that value. The money side (S6) is the manual order's, unchanged.

const at = (iso: string) => new Date(iso);
const DEFECT_REVENUE = "4-1106";

function sides(outcome: PostingOutcome | undefined): string[] {
  if (!outcome || outcome.kind !== "journal") throw new Error(`expected a journal, got ${JSON.stringify(outcome)}`);
  return outcome.lines.map((line) => (line.debit > 0 ? `Dr ${line.accountCode} ${line.debit}` : `Cr ${line.accountCode} ${line.credit}`));
}

function find(events: PostingEvent[], sourceType: string, sourceEvent: string, sourceId?: string): PostingEvent {
  const event = events.find((e) => e.key.sourceType === sourceType && e.key.sourceEvent === sourceEvent && (sourceId === undefined || e.key.sourceId === sourceId));
  if (!event) throw new Error(`no ${sourceType}/${sourceEvent} in ${JSON.stringify(events.map((e) => e.key))}`);
  return event;
}

function net(events: PostingEvent[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const event of events) {
    if (event.outcome.kind !== "journal") continue;
    for (const line of event.outcome.lines) totals.set(line.accountCode, (totals.get(line.accountCode) ?? 0) + line.debit - line.credit);
  }
  return totals;
}

const sale = (overrides: Partial<OrderDefectMovementSnapshot> = {}): OrderDefectMovementSnapshot => ({
  id: "dm-sale",
  kind: "sale",
  sku: "CYRA-SAGE-XL",
  valueAmount: -2 * 140_000,
  occurredAt: "2026-12-16",
  ...overrides,
});

/** A WhatsApp order: 1 sellable Haura (250.000, HPP 87.917) + 2 defect Cyra XL typed at 100.000 each
 * (carried value 140.000/pcs, the batch's provisional HPP), ongkir 15.000, paid by transfer. */
function order(overrides: Partial<OrderSnapshot> = {}): OrderSnapshot {
  return {
    id: "ord-defect",
    orderNo: "ORD-202612-0100",
    channelId: "whatsapp",
    status: "shipped",
    paymentStatus: null,
    subtotalAmount: 450_000,
    shippingAmount: 15_000,
    discountAmount: 0,
    totalAmount: 465_000,
    shippingSubsidyAmount: null,
    shippedAt: at("2026-12-17T04:00:00Z"),
    cancelledAt: null,
    returnedAt: null,
    marketplaceShippedAt: null,
    marketplaceReturnedAt: null,
    manualPayment: { method: "transfer", cashAccountCode: "1-1201", paidOn: "2026-12-16", receivedInto: null },
    movements: [{ id: "sm-1", type: "sale", sku: "HAURA-M", valueAmount: -87_917, createdAt: at("2026-12-16T02:00:00Z") }],
    defectMovements: [sale()],
    defectSubtotalAmount: 200_000,
    payments: [],
    shipments: [],
    fees: [],
    ...overrides,
  };
}

describe("D1: defect units leave defect stock for the order", () => {
  test("Dr 1-1505 / Cr 1-1506 at the carried value, dated occurred_at", () => {
    const events = salesEvents(order(), defaultContext());
    const d1 = find(events, "defect_movement", "sale", "dm-sale");
    expect(d1.sourceDate).toBe("2026-12-16");
    expect(sides(d1.outcome)).toEqual(["Dr 1-1505 280000", "Cr 1-1506 280000"]);
  });
});

describe("S3 of an order with defect lines", () => {
  test("revenue on the mapped defect account and the channel's account; HPP at the carried value", () => {
    const events = salesEvents(order(), defaultContext());
    const s3 = find(events, "order", "recognised");
    expect(sides(s3.outcome)).toEqual([
      "Dr 2-1201 465000",
      "Dr 5-1101 367917",
      "Cr 4-1105 250000",
      `Cr ${DEFECT_REVENUE} 200000`,
      "Cr 2-1203 15000",
      "Cr 1-1505 367917",
    ]);
  });

  test("the defect revenue follows the accountant's re-mapping, never a code in the rule", () => {
    const events = salesEvents(order(), defaultContext({ mappings: { "revenue.defect_goods": "4-1105" } }));
    const s3 = find(events, "order", "recognised");
    expect(sides(s3.outcome)).toContain("Cr 4-1105 250000");
    expect(sides(s3.outcome)).toContain("Cr 4-1105 200000");
  });

  test("an unmapped defect revenue is a posting issue, never a guessed account", () => {
    const events = salesEvents(order(), defaultContext({ mappings: { "revenue.defect_goods": null } }));
    const s3 = find(events, "order", "recognised");
    expect(s3.outcome).toMatchObject({ kind: "issue", issueCode: UNMAPPED_DEFECT_SALES_ISSUE });
  });

  test("an order of defect lines only: all revenue on the defect account, nothing on the channel's", () => {
    const events = salesEvents(order({ movements: [], subtotalAmount: 200_000, totalAmount: 215_000 }), defaultContext());
    const s3 = find(events, "order", "recognised");
    expect(sides(s3.outcome)).toEqual(["Dr 2-1201 215000", "Dr 5-1101 280000", `Cr ${DEFECT_REVENUE} 200000`, "Cr 2-1203 15000", "Cr 1-1505 280000"]);
    // S6 still posts: the units left (defect stock), so the money is a deposit.
    expect(sides(find(events, "order", "collected").outcome)).toEqual(["Dr 1-1201 215000", "Cr 2-1201 215000"]);
  });

  test("after shipping 1-1505 and 1-1506 net out to exactly the carried value moved to HPP", () => {
    const totals = net(salesEvents(order(), defaultContext()));
    expect(totals.get("1-1505") ?? 0).toBe(0);
    expect(totals.get("1-1506")).toBe(-280_000);
    expect(totals.get("5-1101")).toBe(367_917);
    expect(totals.get(DEFECT_REVENUE)).toBe(-200_000);
  });

  test("every journal passes the runner's validation (balanced, postable, D-14 guard)", () => {
    const context = defaultContext();
    for (const event of salesEvents(order(), context)) {
      if (event.outcome.kind !== "journal") continue;
      expect(planEvent(event, SALES_RULE_VERSION, context).kind).toBe("journal");
    }
  });
});

describe("cancel before recognition", () => {
  const cancelled = () =>
    order({
      status: "cancelled",
      shippedAt: null,
      cancelledAt: at("2026-12-16T09:00:00Z"),
      movements: [
        { id: "sm-1", type: "sale", sku: "HAURA-M", valueAmount: -87_917, createdAt: at("2026-12-16T02:00:00Z") },
        { id: "sm-1-back", type: "return", sku: "HAURA-M", valueAmount: 87_917, createdAt: at("2026-12-16T09:00:00Z") },
      ],
      defectMovements: [sale(), { id: "dm-cancel", kind: "cancel", sku: "CYRA-SAGE-XL", valueAmount: 280_000, occurredAt: "2026-12-16" }],
    });

  test("the units go back to defect stock at exactly the value they left at; nothing is recognised", () => {
    const events = salesEvents(cancelled(), defaultContext());
    expect(sides(find(events, "defect_movement", "sale", "dm-cancel").outcome)).toEqual(["Dr 1-1506 280000", "Cr 1-1505 280000"]);
    expect(events.some((event) => event.key.sourceEvent === "recognised")).toBe(false);
    const totals = net(events);
    expect(totals.get("1-1505") ?? 0).toBe(0);
    expect(totals.get("1-1506") ?? 0).toBe(0);
    expect(totals.get("5-1101") ?? 0).toBe(0);
    // The paid manual order's money is owed back, as for any cancelled manual order.
    expect(sides(find(events, "order", "cancelled_paid").outcome)).toEqual(["Dr 2-1201 465000", "Cr 2-1202 465000"]);
  });

  test("the 1-1505 check (Rekonsiliasi) counts the defect units out and back", () => {
    expect(orderAccountMovements(order({ shippedAt: null, status: "to_ship" }), "2026-12-01", "2026-12-31").soldNotShipped).toBe(87_917 + 280_000);
    expect(orderAccountMovements(cancelled(), "2026-12-01", "2026-12-31").soldNotShipped).toBe(0);
    expect(orderAccountMovements(order(), "2026-12-01", "2026-12-31").soldNotShipped).toBe(0);
  });
});

describe("rule version (D-31)", () => {
  test("an order with a defect line is stamped with the new version", () => {
    const events = salesEvents(order(), defaultContext());
    expect(events.every((event) => event.ruleVersion === undefined)).toBe(true);
    expect(SALES_RULE_VERSION).toBe(3);
  });

  test("an order without a defect line keeps version 2 on every event, so its journals are never re-derived", () => {
    const events = salesEvents(order({ defectMovements: [], defectSubtotalAmount: 0, subtotalAmount: 250_000, totalAmount: 265_000 }), defaultContext());
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.ruleVersion === SALES_RULE_VERSION_WITHOUT_DEFECTS)).toBe(true);
    const planned = planEvent(find(events, "order", "recognised"), SALES_RULE_VERSION, defaultContext());
    expect(planned).toMatchObject({ kind: "journal", ruleVersion: 2 });
  });
});
