import type { PaidFromSource } from "@ammari/db/schema";
import { jakartaDateOf } from "../dates";
import type { JournalLineDraft } from "../journal";
import { paidFromSide } from "./funding";
import { ACCESSORY_MOVEMENT_SOURCE_TYPE, FABRIC_MOVEMENT_SOURCE_TYPE, type RawMaterialKind } from "./raw-materials";
import { negateOutcome, resolveOrIssue, systemAccount, type PostingContext, type PostingEvent, type PostingKey, type PostingOutcome, type PostingRule } from "./types";

// Legacy purchases (docs/plans/books-from-october.md §4.3, session S4). A legacy purchase is a pre-PO
// raw purchase: a `type = 'purchase'` row of fabric_stock_movements / accessory_movements not written
// by a goods receipt (read-only history since 0024, 19 Oct 2026), whose value_amount is the total
// paid. It has no payment rows: it is a cash purchase, paid in full on its purchase date (A2).
//
//   (fabric_stock_movement | accessory_movement, id, legacy_purchase), dated purchased_at [Q-9]:
//     Dr 1-1501 Persediaan bahan kain / 1-1502 Persediaan aksesoris / Cr the "Dibayar dari" account of
//     its legacy_purchase_funding row (1-1201 / 1-1101 with that cash dimension, 3-1001 Modal pemilik
//     without one), value_amount. No funding row → paid_from_missing. No utang and no supplier
//     dimension (the supplier is free text only).
//   (same source type, <purchase_void row id>, legacy_purchase_void), dated the void row's created_at
//     (Jakarta): the exact negation, posted only while the original has an active journal.
// Dated before the books start → nothing: its stock, if still on hand on 30 Sep, is in the 1 Oct
// in-kind contribution instead [Q-3]. The keys are the ones raw_material_adjustment used for its
// `legacy_raw_purchase` issue (that rule no longer emits them), so the runner resolves those issues
// when this rule posts. Purchase-side for the D-14 guard (purchase-guard.ts): never an expense line.

export const LEGACY_PURCHASE_RULE_VERSION = 1;
export const LEGACY_PURCHASE_EVENT = "legacy_purchase";
export const LEGACY_PURCHASE_VOID_EVENT = "legacy_purchase_void";
export const LEGACY_PURCHASE_VALUE_INVALID_ISSUE = "legacy_purchase_value_invalid";

export interface LegacyPurchaseSnapshot {
  id: string;
  material: RawMaterialKind;
  itemName: string;
  /** Free-text supplier as typed then. */
  supplier: string | null;
  /** The purchase date (the day the money left). */
  purchasedAt: string;
  /** The total paid. */
  valueAmount: number;
  /** legacy_purchase_funding.paid_from; null when the row has no funding row. */
  paidFrom: PaidFromSource | null;
  /** The purchase_void row that reverses it, if any. */
  voidMovement: { id: string; createdAt: Date } | null;
}

const INVENTORY_KEY: Record<RawMaterialKind, string> = { fabric: "inventory.fabric", accessory: "inventory.accessory" };

export function legacySourceType(material: RawMaterialKind): string {
  return material === "fabric" ? FABRIC_MOVEMENT_SOURCE_TYPE : ACCESSORY_MOVEMENT_SOURCE_TYPE;
}

function describe(purchase: LegacyPurchaseSnapshot): string {
  return `Pembelian bahan cara lama: ${purchase.itemName}${purchase.supplier ? ` dari ${purchase.supplier}` : ""}`;
}

export function legacyPurchaseOutcome(purchase: LegacyPurchaseSnapshot, context: PostingContext): PostingOutcome {
  if (purchase.valueAmount === 0) return { kind: "none" };
  // A purchase row's value is the total paid, never negative (recordFabricPurchase/recordAccessoryPurchase
  // refuse it); one that is would post a reversed journal, so it is an issue, never guessed.
  if (purchase.valueAmount < 0) {
    return { kind: "issue", issueCode: LEGACY_PURCHASE_VALUE_INVALID_ISSUE, details: { material: purchase.material, itemName: purchase.itemName, valueAmount: purchase.valueAmount } };
  }
  return resolveOrIssue(() => {
    const funding = paidFromSide(purchase.paidFrom, context, {
      recordType: "legacy_purchase",
      material: purchase.material,
      itemName: purchase.itemName,
      purchasedAt: purchase.purchasedAt,
      valueAmount: purchase.valueAmount,
    });
    const inventory = systemAccount(context, INVENTORY_KEY[purchase.material]);
    const memo = purchase.supplier ? `${purchase.itemName} (${purchase.supplier})` : purchase.itemName;
    const dims = { memo, ...(funding.cashAccountCode ? { cashAccountCode: funding.cashAccountCode } : {}) };
    const lines: JournalLineDraft[] = [
      { accountCode: inventory, debit: purchase.valueAmount, credit: 0, ...dims },
      { accountCode: funding.accountCode, debit: 0, credit: purchase.valueAmount, ...dims },
    ];
    return { kind: "journal", description: describe(purchase), lines };
  });
}

export function legacyPurchaseEvents(purchase: LegacyPurchaseSnapshot, context: PostingContext): PostingEvent[] {
  const sourceType = legacySourceType(purchase.material);
  const original: PostingKey = { sourceType, sourceId: purchase.id, sourceEvent: LEGACY_PURCHASE_EVENT };
  const outcome: PostingOutcome = purchase.purchasedAt < context.postingStartDate ? { kind: "none" } : legacyPurchaseOutcome(purchase, context);
  const events: PostingEvent[] = [{ key: original, sourceDate: purchase.purchasedAt, outcome }];
  if (purchase.voidMovement) {
    events.push({
      key: { sourceType, sourceId: purchase.voidMovement.id, sourceEvent: LEGACY_PURCHASE_VOID_EVENT },
      sourceDate: jakartaDateOf(purchase.voidMovement.createdAt),
      // Built from the rule, not copied from the stored journal, so a re-map re-derives both.
      outcome: negateOutcome(legacyPurchaseOutcome(purchase, context), `Pembatalan pembelian bahan cara lama: ${purchase.itemName}`),
      requiresActiveJournalFor: original,
    });
  }
  return events;
}

export const legacyPurchaseRule: PostingRule<LegacyPurchaseSnapshot> = {
  name: "legacy_raw_purchase",
  ruleVersion: LEGACY_PURCHASE_RULE_VERSION,
  events: legacyPurchaseEvents,
};
