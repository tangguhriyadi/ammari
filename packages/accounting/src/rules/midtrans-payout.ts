import { MIDTRANS_PAYOUT_SOURCE_TYPE, type MidtransPayoutEmailStatus } from "@ammari/db/schema";
import { jakartaDateOf } from "../dates";
import type { JournalLineDraft } from "../journal";
import { midtransPayoutPostingEligibility } from "../midtrans-payout/eligibility";
import { mappedAccount, resolveOrIssue, systemAccount, type PostingContext, type PostingEvent, type PostingKey, type PostingOutcome, type PostingRule } from "./types";

// Rule W12 "Midtrans payout (email)", version 1 (docs/plans/midtrans-payout-email.md §6; D-28). One journal per
// payout id from a stored "Payout Request" email:
//
//   Dr cash.midtrans_payout (default 1-1201)  net
//   Dr expense.payment_gateway (6-1203)       fee = gross − refund − net (MDR + transaction fee + transfer fee,
//                                             the email's own rounding included), only when > 0
//   Cr receivable.midtrans (1-1301)           gross − refund − remainder
//   Cr remainder account (owner-chosen)       remainder (approved rows only, §8)
//
// dated on the email's Jakarta date (the runner moves it into the first open month when that month is closed,
// D-23). Pure, like every rule: the loader (../midtrans-payout-loaders.ts) reads the row plus its live context
// (open 1-1301, coverage, settings, an active W12 journal).
//
// Order of decisions, never widened by a later one:
//   1. eligibility (../midtrans-payout/eligibility.ts): only `pending` and `approved` rows with parsed fields post;
//      a dkim_expired row only when approved with a recorded reviewer. `voided` → none (the runner reverses the
//      active journal, §6.5); manual / needs_review → none (they never post, and an issue left open from their
//      `pending` days is resolved); any other ineligible row → the issue `midtrans_payout_not_eligible`.
//   2. the checks c1–c8 (§6.1). The first failure is the issue code; `details.failedChecks` lists every failing
//      check so the review page can show them all. The owner's approval (§8) waives exactly c4 (destination), c7
//      (refund), the conflict hold, and c6 only through a recorded remainder: c1–c3 (the parse is wrong), c5
//      (covered/duplicate) and c8 always hold. A remainder is never guessed: gross above the open 1-1301 is held
//      with the amounts shown until the owner names a remainder account.
//   3. c4 and c6 are checked only while the payout has no active W12 journal (c4 also not for a covered payout, which
//      c5 holds anyway). Once posted, the destination settings may change (the owner moves banks) and the open
//      1-1301 balance (this journal excluded) can still move (a late W4 refund dated before the email); neither is a
//      reason to hold or flag an already-booked payout (the aging warning, §9.5, watches 1-1301).
//   4. A remainder (gross above the open 1-1301) is never offered or posted while a paid web payment dated on or
//      before the email has no active W1 journal yet (`midtrans_payout_orders_unposted`, held until W1 catches up):
//      that order's money would otherwise be booked once as the remainder and again by its own W1. An approved
//      remainder must still equal gross − refund − open when the journal is written; any other value is
//      `midtrans_payout_remainder_stale` (the owner approves again with the new figure).

export const MIDTRANS_PAYOUT_RULE_VERSION = 1;
export const MIDTRANS_PAYOUT_EVENT = "paid_out";
export { MIDTRANS_PAYOUT_SOURCE_TYPE };

export const MIDTRANS_PAYOUT_ISSUES = {
  notEligible: "midtrans_payout_not_eligible",
  amountsMismatch: "midtrans_payout_amounts_mismatch",
  fractionalAmount: "midtrans_payout_fractional_amount",
  destinationMismatch: "midtrans_payout_destination_mismatch",
  settingsMissing: "midtrans_payout_settings_missing",
  covered: "midtrans_payout_covered",
  duplicate: "midtrans_payout_duplicate",
  conflict: "midtrans_payout_conflict",
  grossExceedsOpen: "midtrans_payout_gross_exceeds_open",
  refundPresent: "midtrans_payout_refund_present",
  remainderInvalid: "midtrans_payout_remainder_invalid",
  remainderStale: "midtrans_payout_remainder_stale",
  ordersUnposted: "midtrans_payout_orders_unposted",
} as const;
export type MidtransPayoutIssueCode = (typeof MIDTRANS_PAYOUT_ISSUES)[keyof typeof MIDTRANS_PAYOUT_ISSUES];

/** Issues "Bukukan setelah dicek" may clear (§8): approval waives c4, c7 and the conflict hold; c6 needs a
 * remainder account (or turns out fine once W1 catches up). Never c1/c2/c3 (arithmetic), c5 or the rest. */
export const MIDTRANS_PAYOUT_APPROVABLE_ISSUES: readonly MidtransPayoutIssueCode[] = [
  MIDTRANS_PAYOUT_ISSUES.destinationMismatch,
  MIDTRANS_PAYOUT_ISSUES.settingsMissing,
  MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen,
  MIDTRANS_PAYOUT_ISSUES.refundPresent,
  MIDTRANS_PAYOUT_ISSUES.conflict,
];

export interface MidtransPayoutDestinationSetting {
  bankName: string;
  accountName: string;
  accountLast4: string;
}

export interface MidtransPayoutSnapshot {
  id: string;
  payoutId: string;
  status: MidtransPayoutEmailStatus;
  dkimExpired: boolean;
  reviewedByStaffUserId: string | null;
  emailDate: Date;
  /** The six summary values, in sen (null when the parse failed). */
  grossSen: number | null;
  mdrSen: number | null;
  transactionFeeSen: number | null;
  refundSen: number | null;
  transferFeeSen: number | null;
  netSen: number | null;
  destBankName: string | null;
  destAccountName: string | null;
  destAccountLast4: string | null;
  /** Owner-chosen at approval (§8): whole rupiah. */
  remainderAccountCode: string | null;
  remainderAmount: number | null;
  // ---- live context, read by the loader on every run ----
  /** The open balance of receivable.midtrans in the main books (§6.2), whole rupiah: active journals dated on or
   * before the email's Jakarta date, this payout's own W12 journal excluded. */
  openReceivable: number;
  /** A midtrans_payout_coverage row exists for the payout id. */
  covered: boolean;
  /** A later email for the same payout with different values (`duplicate` / `payout_conflict`, §7). */
  conflict: boolean;
  /** Other live rows for the payout id (the partial unique index keeps this 0; checked anyway). */
  otherLiveRows: number;
  /** The payout's W12 key has an active journal. */
  hasActiveJournal: boolean;
  /** The owner rejected the payout id ("Tolak", 0074 midtrans_payout_rejections). */
  ownerRejected: boolean;
  /** Paid web payments (W1's paid states) dated from the books start through the email's Jakarta date whose W1
   * journal is not active yet: their count and their gross, whole rupiah. Read only for rows that can post. */
  unpostedPaidCount: number;
  unpostedPaidAmount: number;
  settings: MidtransPayoutDestinationSetting | null;
}

export function midtransPayoutKey(payoutId: string): PostingKey {
  return { sourceType: MIDTRANS_PAYOUT_SOURCE_TYPE, sourceId: payoutId, sourceEvent: MIDTRANS_PAYOUT_EVENT };
}

/** §5.3: round half up to whole rupiah, on sen. Only defined for x ≥ 0. */
export function roundHalfUpToRupiahSen(sen: number): number {
  if (!Number.isSafeInteger(sen) || sen < 0) throw new RangeError(`roundHalfUpToRupiahSen: ${sen} is not a non-negative integer`);
  return Math.floor((sen + 50) / 100) * 100;
}

function normalizeText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** c4: bank name, account name and last 4 digits each equal the setting, case- and whitespace-insensitive. */
export function destinationMatches(row: Pick<MidtransPayoutSnapshot, "destBankName" | "destAccountName" | "destAccountLast4">, setting: MidtransPayoutDestinationSetting): boolean {
  if (row.destBankName === null || row.destAccountName === null || row.destAccountLast4 === null) return false;
  return (
    normalizeText(row.destBankName) === normalizeText(setting.bankName) &&
    normalizeText(row.destAccountName) === normalizeText(setting.accountName) &&
    row.destAccountLast4.trim() === setting.accountLast4.trim()
  );
}

interface ParsedAmounts {
  grossSen: number;
  mdrSen: number;
  transactionFeeSen: number;
  refundSen: number;
  transferFeeSen: number;
  netSen: number;
}

function parsedAmounts(row: MidtransPayoutSnapshot): ParsedAmounts | null {
  const { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen } = row;
  if (grossSen === null || mdrSen === null || transactionFeeSen === null || refundSen === null || transferFeeSen === null || netSen === null) return null;
  return { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen };
}

interface Failure {
  code: MidtransPayoutIssueCode;
  check: string;
  details?: Record<string, unknown>;
}

/** The §6.1 checks c1–c7 (c8 is the account resolution in the journal builder), in the order the issue code is
 * chosen. Approval-waived checks are left out for an approved row. */
export function midtransPayoutCheckFailures(row: MidtransPayoutSnapshot, amounts: ParsedAmounts): Failure[] {
  const approved = row.status === "approved";
  const failures: Failure[] = [];
  const { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen } = amounts;

  // c1: the email's own arithmetic.
  const expectedNetSen = grossSen - mdrSen - transactionFeeSen - refundSen - transferFeeSen;
  if (expectedNetSen < 0 || roundHalfUpToRupiahSen(expectedNetSen) !== netSen) {
    failures.push({ code: MIDTRANS_PAYOUT_ISSUES.amountsMismatch, check: "c1", details: { expectedNetSen, netSen } });
  }
  // c2: what the journal books must be whole rupiah.
  const fractional = (["grossSen", "netSen", "refundSen"] as const).filter((key) => amounts[key] % 100 !== 0);
  if (fractional.length > 0) failures.push({ code: MIDTRANS_PAYOUT_ISSUES.fractionalAmount, check: "c2", details: { fields: fractional } });
  // c3: the fee line agrees with the email's fees within its rounding (< 1 rupiah).
  const feeSen = grossSen - refundSen - netSen;
  const emailFeesSen = mdrSen + transactionFeeSen + transferFeeSen;
  if (feeSen < 0 || Math.abs(feeSen - emailFeesSen) >= 100) {
    failures.push({ code: MIDTRANS_PAYOUT_ISSUES.amountsMismatch, check: "c3", details: { feeSen, emailFeesSen } });
  }
  // c5: never post a payout booked by hand, nor a second live row.
  if (row.covered) failures.push({ code: MIDTRANS_PAYOUT_ISSUES.covered, check: "c5" });
  if (row.otherLiveRows > 0) failures.push({ code: MIDTRANS_PAYOUT_ISSUES.duplicate, check: "c5", details: { otherLiveRows: row.otherLiveRows } });
  if (row.conflict && !approved) failures.push({ code: MIDTRANS_PAYOUT_ISSUES.conflict, check: "c5" });
  // c4: the money went to Bank Ammari. Approval means the owner confirmed it. Never re-checked once booked or covered.
  if (!approved && !row.hasActiveJournal && !row.covered) {
    if (row.settings === null) failures.push({ code: MIDTRANS_PAYOUT_ISSUES.settingsMissing, check: "c4" });
    else if (!destinationMatches(row, row.settings)) failures.push({ code: MIDTRANS_PAYOUT_ISSUES.destinationMismatch, check: "c4" });
  }
  // c7: a refund inside the payout waits for the D-9 check (§6.4).
  if (refundSen > 0 && !approved) failures.push({ code: MIDTRANS_PAYOUT_ISSUES.refundPresent, check: "c7", details: { refund: refundSen / 100 } });
  // c6 (§6.2): gross never above the open receivable; any excess is a remainder the owner decides on.
  const fractionalBlocks = fractional.length > 0;
  if (!fractionalBlocks) {
    const gross = grossSen / 100;
    const refund = refundSen / 100;
    const remainder = approved ? (row.remainderAmount ?? 0) : 0;
    if (remainder < 0 || remainder > gross - refund) {
      failures.push({ code: MIDTRANS_PAYOUT_ISSUES.remainderInvalid, check: "c6", details: { gross, refund, remainder } });
    } else if (!row.hasActiveJournal) {
      // Pending: gross ≤ open (§6.1 c6). Approved: what is credited to 1-1301 after the owner's remainder.
      const credited = approved ? gross - refund - remainder : gross;
      const exceeds = credited > row.openReceivable;
      // A remainder is only ever what is left once every paid web order is on 1-1301 (decision 4 above).
      if ((exceeds || remainder > 0) && row.unpostedPaidCount > 0) {
        failures.push({ code: MIDTRANS_PAYOUT_ISSUES.ordersUnposted, check: "c6", details: { count: row.unpostedPaidCount, amount: row.unpostedPaidAmount } });
      }
      if (exceeds) {
        failures.push({
          code: MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen,
          check: "c6",
          details: { gross, open: row.openReceivable, remainder: gross - row.openReceivable, refund, chosenRemainder: remainder },
        });
      } else if (remainder > 0 && remainder !== gross - refund - row.openReceivable) {
        failures.push({ code: MIDTRANS_PAYOUT_ISSUES.remainderStale, check: "c6", details: { chosenRemainder: remainder, remainder: Math.max(0, gross - refund - row.openReceivable), open: row.openReceivable } });
      }
    }
  }
  return failures;
}

function issue(failures: Failure[], row: MidtransPayoutSnapshot): PostingOutcome {
  const [first] = failures;
  if (!first) throw new Error("issue() needs at least one failure");
  return {
    kind: "issue",
    issueCode: first.code,
    details: { payoutId: row.payoutId, emailId: row.id, failedChecks: failures.map((f) => ({ check: f.check, code: f.code })), ...first.details },
  };
}

/** c8 on its own (the mappings resolve), for the review page: the issue it would raise, or null. */
export function midtransPayoutAccountIssue(context: PostingContext): { issueCode: string; details: Record<string, unknown> } | null {
  const outcome = resolveOrIssue(() => {
    midtransPayoutAccounts(context);
    return { kind: "none" };
  });
  return outcome.kind === "issue" ? { issueCode: outcome.issueCode, details: outcome.details } : null;
}

function midtransPayoutAccounts(context: PostingContext): { bank: string; receivable: string; feeAccount: string } {
  return {
    bank: mappedAccount(context, "cash.midtrans_payout", "unmapped_payment_method", { method: "midtrans_payout" }),
    receivable: systemAccount(context, "receivable.midtrans"),
    feeAccount: systemAccount(context, "expense.payment_gateway"),
  };
}

export function midtransPayoutOutcome(row: MidtransPayoutSnapshot, context: PostingContext): PostingOutcome {
  const amounts = parsedAmounts(row);
  if (!amounts) return { kind: "issue", issueCode: MIDTRANS_PAYOUT_ISSUES.notEligible, details: { payoutId: row.payoutId, emailId: row.id, reason: "not_parsed" } };
  const failures = midtransPayoutCheckFailures(row, amounts);
  if (failures.length > 0) return issue(failures, row);

  return resolveOrIssue(() => {
    // c8: mappings resolve.
    const { bank, receivable, feeAccount } = midtransPayoutAccounts(context);
    const gross = amounts.grossSen / 100;
    const refund = amounts.refundSen / 100;
    const net = amounts.netSen / 100;
    const fee = gross - refund - net;
    const remainder = row.status === "approved" ? (row.remainderAmount ?? 0) : 0;
    const d = { channelId: "web" as const };
    const lines: JournalLineDraft[] = [{ accountCode: bank, debit: net, credit: 0, cashAccountCode: bank, ...d }];
    if (fee > 0) lines.push({ accountCode: feeAccount, debit: fee, credit: 0, ...d });
    const receivableCredit = gross - refund - remainder;
    if (receivableCredit > 0) lines.push({ accountCode: receivable, debit: 0, credit: receivableCredit, ...d });
    if (remainder > 0) {
      // The CHECK pairs the code with the amount; an approved remainder without one is a broken row.
      if (row.remainderAccountCode === null) return { kind: "issue", issueCode: MIDTRANS_PAYOUT_ISSUES.remainderInvalid, details: { payoutId: row.payoutId, emailId: row.id } };
      lines.push({ accountCode: row.remainderAccountCode, debit: 0, credit: remainder, ...d });
    }
    return { kind: "journal", description: `Pencairan Midtrans ${row.payoutId}`, lines };
  });
}

export const midtransPayoutRule: PostingRule<MidtransPayoutSnapshot> = {
  name: "midtrans_payout",
  ruleVersion: MIDTRANS_PAYOUT_RULE_VERSION,
  events(row, context): PostingEvent[] {
    const key = midtransPayoutKey(row.payoutId);
    const sourceDate = jakartaDateOf(row.emailDate);
    const eligibility = midtransPayoutPostingEligibility(row);
    if (!eligibility.eligible) {
      // voided → reversed by the runner (§6.5). manual / needs_review never post: `none` also resolves an issue
      // left from the row's `pending` days. Anything else that reaches here is held, visibly.
      if (row.status === "voided" || row.status === "manual" || row.status === "needs_review") return [{ key, sourceDate, outcome: { kind: "none" } }];
      return [{ key, sourceDate, outcome: { kind: "issue", issueCode: MIDTRANS_PAYOUT_ISSUES.notEligible, details: { payoutId: row.payoutId, emailId: row.id, reason: eligibility.reason } } }];
    }
    if (sourceDate < context.postingStartDate) return [{ key, sourceDate, outcome: { kind: "none" } }];
    return [{ key, sourceDate, outcome: midtransPayoutOutcome(row, context) }];
  },
};
