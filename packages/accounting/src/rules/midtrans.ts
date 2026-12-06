import { jakartaDateOf } from "../dates";
import type { JournalLineDraft } from "../journal";
import { PAYMENT_GATEWAY_FEE_COMPONENT } from "./sales";
import { resolveOrIssue, systemAccount, type PostingContext, type PostingEvent, type PostingOutcome, type PostingRule } from "./types";

// Midtrans MDR (docs/plans/accounting.md §4.2 W2; D-8). The rule code ships in
// Session 9 against snapshots shaped like fee work A/B (a post-launch feature, not in the repo yet):
// A writes one order_channel_fees row of component `payment_gateway_fee` with `source` estimate |
// actual per paid checkout order; B overwrites it with the actual fee and fills order_settlements.
// The `source` column exists since migration 0061 (shared with TikTok T7, which writes estimate |
// actual for its marketplace fees); the component does not yet, so W2 is not in
// defaultPostingSources(); its loader comes with fee work A.
//
//   W2 (order_channel_fee, id, mdr), the order's paid_at: Dr 6-1203 Biaya payment gateway / Cr 1-1301
//      Piutang Midtrans, the row's amount (PPN included: Ammari is not PKP, D-21). B overwriting the
//      estimate changes the row in place: the engine reverses the estimate's journal and posts the
//      actual one, into the first open month when the paid month is closed (D-8, D-23). A refund
//      never reverses it (Midtrans keeps the MDR).
//   W5 (order_settlement) is retired as a posting rule (D-28, midtrans-payout-email.md §6.3, Session 4): every
//      Midtrans payout is booked by W12 from the "Payout Request" email (rules/midtrans-payout.ts), the only rule
//      that books Midtrans money into the bank. order_settlements, once fee work B fills it, feeds only
//      Rekonsiliasi check 3a.

export const ORDER_CHANNEL_FEE_SOURCE_TYPE = "order_channel_fee";

export type MdrSource = "estimate" | "actual";

export interface MdrFeeSnapshot {
  id: string;
  orderId: string;
  orderNo: string;
  component: string;
  amount: number;
  source: MdrSource;
  /** The order's paid_at; null for an order not (or no longer) paid. */
  paidAt: Date | null;
}

function signed(accountCode: string, amount: number, extra: Partial<JournalLineDraft>): JournalLineDraft {
  return { accountCode, debit: Math.max(amount, 0), credit: Math.max(-amount, 0), ...extra };
}

export function mdrOutcome(fee: MdrFeeSnapshot, context: PostingContext): PostingOutcome {
  if (fee.amount === 0) return { kind: "none" };
  return resolveOrIssue(() => {
    const d = { orderId: fee.orderId, channelId: "web" as const };
    const label = fee.source === "actual" ? "sebenarnya" : "perkiraan";
    return {
      kind: "journal",
      description: `Biaya Midtrans (${label}) pesanan ${fee.orderNo}`,
      lines: [signed(systemAccount(context, "expense.payment_gateway"), fee.amount, d), signed(systemAccount(context, "receivable.midtrans"), -fee.amount, d)],
    };
  });
}

export const mdrRule: PostingRule<MdrFeeSnapshot> = {
  name: "midtrans_mdr",
  ruleVersion: 1,
  events(fee, context): PostingEvent[] {
    if (fee.component !== PAYMENT_GATEWAY_FEE_COMPONENT) return [];
    const eventKey = { sourceType: ORDER_CHANNEL_FEE_SOURCE_TYPE, sourceId: fee.id, sourceEvent: "mdr" };
    if (!fee.paidAt) return [{ key: eventKey, sourceDate: context.postingStartDate, outcome: { kind: "none" } }];
    const date = jakartaDateOf(fee.paidAt);
    return [{ key: eventKey, sourceDate: date, outcome: date < context.postingStartDate ? { kind: "none" } : mdrOutcome(fee, context) }];
  },
};
