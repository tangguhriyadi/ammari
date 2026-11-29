import { describe, expect, test } from "vitest";
import { planEvent } from "../src/plan";
import { purchaseGuardViolations } from "../src/purchase-guard";
import { LEGACY_PURCHASE_RULE_VERSION, legacyPurchaseRule, type LegacyPurchaseSnapshot } from "../src/rules/legacy-purchases";
import type { PostingEvent, PostingOutcome } from "../src/rules/types";
import { defaultContext } from "./context";

// Legacy purchases (docs/plans/books-from-october.md §4.3, session S4): a pre-PO raw purchase is a
// cash purchase paid in full on its purchase date [Q-9]: Dr 1-1501/1-1502 / Cr the "Dibayar dari"
// account of its legacy_purchase_funding row. Pure: snapshot → events.

const october = defaultContext({ postingStartDate: "2026-10-01" });

function legacy(overrides: Partial<LegacyPurchaseSnapshot> = {}): LegacyPurchaseSnapshot {
  return {
    id: "mv-1",
    material: "fabric",
    itemName: "Katun Jepang Hitam",
    supplier: "Toko Kain Laksmi",
    purchasedAt: "2026-10-05",
    valueAmount: 1_250_000,
    paidFrom: "owner_personal",
    voidMovement: null,
    ...overrides,
  };
}

function sides(outcome: PostingOutcome | undefined): string[] {
  if (outcome?.kind !== "journal") throw new Error(`expected a journal, got ${JSON.stringify(outcome)}`);
  return outcome.lines.map((line) => (line.debit > 0 ? `Dr ${line.accountCode} ${line.debit}` : `Cr ${line.accountCode} ${line.credit}`));
}

const events = (snapshot: LegacyPurchaseSnapshot, context = october): PostingEvent[] => legacyPurchaseRule.events(snapshot, context);

describe("legacy_raw_purchase v1", () => {
  test("a new rule at version 1, keyed like the old issue", () => {
    expect(legacyPurchaseRule.name).toBe("legacy_raw_purchase");
    expect(legacyPurchaseRule.ruleVersion).toBe(1);
    expect(LEGACY_PURCHASE_RULE_VERSION).toBe(1);
    const [event] = events(legacy());
    expect(event?.key).toEqual({ sourceType: "fabric_stock_movement", sourceId: "mv-1", sourceEvent: "legacy_purchase" });
    expect(events(legacy({ material: "accessory" }))[0]?.key.sourceType).toBe("accessory_movement");
  });

  test("owner-funded fabric: Dr 1-1501 / Cr 3-1001, dated the purchase date, no cash dimension, memo item and supplier", () => {
    const [event] = events(legacy());
    expect(event?.sourceDate).toBe("2026-10-05");
    expect(sides(event?.outcome)).toEqual(["Dr 1-1501 1250000", "Cr 3-1001 1250000"]);
    if (event?.outcome.kind !== "journal") throw new Error();
    expect(event.outcome.lines.every((line) => !line.cashAccountCode && !line.supplierId)).toBe(true);
    expect(event.outcome.lines.map((line) => line.memo)).toEqual(["Katun Jepang Hitam (Toko Kain Laksmi)", "Katun Jepang Hitam (Toko Kain Laksmi)"]);
    expect(event.outcome.description).toBe("Pembelian bahan cara lama: Katun Jepang Hitam dari Toko Kain Laksmi");
    expect(planEvent(event, 1, october).kind).toBe("journal");
  });

  test.each([
    ["bank", "1-1201"],
    ["cash", "1-1101"],
  ] as const)("%s: Cr %s with that cash dimension; an accessory debits 1-1502", (paidFrom, account) => {
    const [event] = events(legacy({ material: "accessory", itemName: "Kancing", supplier: null, paidFrom, purchasedAt: "2026-10-12" }));
    expect(sides(event?.outcome)).toEqual(["Dr 1-1502 1250000", `Cr ${account} 1250000`]);
    if (event?.outcome.kind !== "journal") throw new Error();
    expect(event.outcome.lines.every((line) => line.cashAccountCode === account)).toBe(true);
    expect(event.outcome.lines[0]?.memo).toBe("Kancing");
  });

  test("no funding row: paid_from_missing, never a default", () => {
    const [event] = events(legacy({ paidFrom: null }));
    expect(event?.outcome).toEqual({
      kind: "issue",
      issueCode: "paid_from_missing",
      details: { recordType: "legacy_purchase", material: "fabric", itemName: "Katun Jepang Hitam", purchasedAt: "2026-10-05", valueAmount: 1_250_000 },
    });
  });

  test("a void posts the exact negation on its own date, only while the original is active", () => {
    const list = events(legacy({ voidMovement: { id: "mv-void", createdAt: new Date("2026-10-20T18:00:00Z") } }));
    expect(list.map((event) => event.key)).toEqual([
      { sourceType: "fabric_stock_movement", sourceId: "mv-1", sourceEvent: "legacy_purchase" },
      { sourceType: "fabric_stock_movement", sourceId: "mv-void", sourceEvent: "legacy_purchase_void" },
    ]);
    const voided = list[1];
    // 18:00 UTC = 01:00 WIB the next day.
    expect(voided?.sourceDate).toBe("2026-10-21");
    expect(voided?.requiresActiveJournalFor).toEqual(list[0]?.key);
    expect(sides(voided?.outcome)).toEqual(["Cr 1-1501 1250000", "Dr 3-1001 1250000"]);
  });

  test("dated before the books start: nothing (its stock is in the 1 Oct contribution); its void still waits on an original that never posts", () => {
    const list = events(legacy({ purchasedAt: "2026-09-28", voidMovement: { id: "mv-void", createdAt: new Date("2026-10-03T03:00:00Z") } }));
    expect(list[0]?.outcome).toEqual({ kind: "none" });
    expect(list[1]?.requiresActiveJournalFor).toEqual(list[0]?.key);
    // With today's 1 Dec start, every Oct-Nov legacy purchase is "none" too.
    expect(events(legacy(), defaultContext())[0]?.outcome).toEqual({ kind: "none" });
  });

  test("a value of 0 posts nothing; a negative one is an issue, never a reversed journal", () => {
    expect(events(legacy({ valueAmount: 0 }))[0]?.outcome).toEqual({ kind: "none" });
    expect(events(legacy({ valueAmount: -5 }))[0]?.outcome).toMatchObject({ kind: "issue", issueCode: "legacy_purchase_value_invalid" });
  });

  test("a pre-start purchase without funding, voided inside the books: the purchase is none and the void only waits on it (never posted, no issue raised by the runner)", () => {
    const list = events(legacy({ purchasedAt: "2026-09-28", paidFrom: null, voidMovement: { id: "mv-void", createdAt: new Date("2026-10-03T03:00:00Z") } }));
    expect(list[0]?.outcome).toEqual({ kind: "none" });
    expect(list[1]?.requiresActiveJournalFor).toEqual(list[0]?.key);
    expect(list[1]?.requiresActiveJournalAcrossBooks).toBeUndefined();
  });

  test("a change of \"Dibayar dari\" changes the content hash", () => {
    const hash = (paidFrom: "bank" | "owner_personal") => {
      const planned = planEvent(events(legacy({ paidFrom, purchasedAt: "2026-10-12" }))[0]!, 1, october);
      return planned.kind === "journal" ? planned.contentHash : null;
    };
    expect(hash("bank")).not.toBe(hash("owner_personal"));
  });

  test("D-14: a legacy purchase is purchase-side, so an expense-like line would be refused", () => {
    const [event] = events(legacy());
    if (event?.outcome.kind !== "journal") throw new Error();
    const typeOf = (code: string) => october.accounts.get(code)?.type;
    expect(purchaseGuardViolations(event.key, event.outcome.lines, typeOf, { ownerFundsAccount: "3-1001" })).toEqual([]);
    const asExpense = event.outcome.lines.map((line) => (line.accountCode === "1-1501" ? { ...line, accountCode: "6-1101" } : line));
    expect(purchaseGuardViolations(event.key, asExpense, typeOf, { ownerFundsAccount: "3-1001" }).map((line) => line.accountCode)).toEqual(["6-1101"]);
  });
});
