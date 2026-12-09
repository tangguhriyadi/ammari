import { createHash } from "node:crypto";
import { journalLinesProblems, type JournalLineDraft } from "./journal";
import { purchaseGuardViolations } from "./purchase-guard";
import { ownerFundsAccount } from "./rules/funding";
import type { EngineEntryKind, PostingContext, PostingEvent, PostingKey } from "./rules/types";

// The pure half of the runner (docs/plans/accounting.md §2): turns a rule's event into what the
// database should hold for that key, so every decision is unit-testable without a database.

/** sha256 of what makes a journal "the same": the rule version, the source date, and every line's
 * account, amounts and dimensions in order. Description and memo are left out on purpose: a
 * renamed category or supplier must not re-post history. The entry date is left out too: it moves
 * to the first open month when a period closes, which is not a change of content. */
export function journalContentHash(ruleVersion: number, sourceDate: string, lines: readonly JournalLineDraft[]): string {
  const normalised = {
    v: ruleVersion,
    d: sourceDate,
    l: lines.map((line) => [
      line.accountCode,
      line.debit,
      line.credit,
      line.channelId ?? null,
      line.supplierId ?? null,
      line.orderId ?? null,
      line.cashAccountCode ?? null,
    ]),
  };
  return createHash("sha256").update(JSON.stringify(normalised)).digest("hex");
}

export type PlannedOutcome =
  | {
      kind: "journal";
      key: PostingKey;
      sourceDate: string;
      ruleVersion: number;
      description: string;
      lines: JournalLineDraft[];
      contentHash: string;
      /** PostingEvent.dateFollowsActive. */
      dateFollowsActive?: boolean;
      /** PostingEvent.entryKind; absent = `system`. */
      entryKind?: EngineEntryKind;
    }
  | { kind: "issue"; key: PostingKey; sourceDate: string; issueCode: string; details: Record<string, unknown> }
  | { kind: "none"; key: PostingKey; sourceDate: string };

/** Validates a rule's journal before anything is written (plan §4.8: a rule that cannot balance
 * raises a posting issue instead of plugging silently): the lines' shape and balance (same rules
 * as the database), every account postable, and the D-14 guard for purchase-side sources. */
export function planEvent(event: PostingEvent, ruleVersion: number, context: PostingContext): PlannedOutcome {
  const { key, sourceDate, outcome } = event;
  // Never above the version the caller plans with (a test may plan with an older one on purpose).
  if (event.ruleVersion !== undefined) ruleVersion = Math.min(event.ruleVersion, ruleVersion);
  if (outcome.kind === "none") return { kind: "none", key, sourceDate };
  if (outcome.kind === "issue") return { kind: "issue", key, sourceDate, issueCode: outcome.issueCode, details: outcome.details };

  const problems = journalLinesProblems(outcome.lines);
  if (problems.length > 0) return { kind: "issue", key, sourceDate, issueCode: "invalid_journal", details: { problems } };

  const notPostable = [
    ...new Set(
      outcome.lines.flatMap((line) => [line.accountCode, line.cashAccountCode].filter((code): code is string => typeof code === "string")),
    ),
  ].filter((code) => {
    const account = context.accounts.get(code);
    return !account || !account.isActive || account.isHeader;
  });
  if (notPostable.length > 0) return { kind: "issue", key, sourceDate, issueCode: "account_not_postable", details: { accountCodes: notPostable } };

  const guardViolations = purchaseGuardViolations(key, outcome.lines, (code) => context.accounts.get(code)?.type, { ownerFundsAccount: ownerFundsAccount(context) });
  if (guardViolations.length > 0) {
    return {
      kind: "issue",
      key,
      sourceDate,
      issueCode: "purchase_guard_violation",
      details: { accountCodes: [...new Set(guardViolations.map((line) => line.accountCode))] },
    };
  }

  return {
    kind: "journal",
    key,
    sourceDate,
    ruleVersion,
    description: outcome.description,
    lines: outcome.lines,
    contentHash: journalContentHash(ruleVersion, sourceDate, outcome.lines),
    ...(event.dateFollowsActive ? { dateFollowsActive: true } : {}),
    ...(event.entryKind && event.entryKind !== "system" ? { entryKind: event.entryKind } : {}),
  };
}

/** The active journal's content hash as the runner compares it: for an event whose date follows
 * the active journal (PostingEvent.dateFollowsActive), an active journal with the same lines on its
 * own (older) source date counts as identical, so the event is "unchanged" rather than re-dated. */
export function comparableActiveHash(planned: PlannedOutcome, active: { contentHash: string | null; sourceDate: string | null } | undefined): string | null | undefined {
  if (!active) return undefined;
  if (planned.kind === "journal" && planned.dateFollowsActive && active.sourceDate && active.sourceDate !== planned.sourceDate) {
    const onActiveDate = journalContentHash(planned.ruleVersion, active.sourceDate, planned.lines);
    if (onActiveDate === active.contentHash) return planned.contentHash;
  }
  return active.contentHash;
}

/** Why the runner leaves a key alone (books-from-october.md §4.1, release A), whatever the running
 * rule says:
 *   - `newer_rule`: the active journal was written by a HIGHER rule_version than the running rule's.
 *     A rolled-back release can then never re-derive (or reverse, or raise an issue over) a newer
 *     release's journals with its older rules;
 *   - `before_books`: the rule says `none` and the active journal's own date (its source date, or
 *     the entry date when it has none) is before the books start. Moving the start later by mistake
 *     can then never unpost a month.
 * null = no guard applies; the runner decides as before (decideAction). */
export type GuardHold = "newer_rule" | "before_books";

export function guardHold(
  planned: PlannedOutcome,
  active: { ruleVersion: number | null; sourceDate: string | null; entryDate: string } | undefined,
  runningRuleVersion: number,
  booksStart: string,
): GuardHold | null {
  if (!active) return null;
  if (active.ruleVersion !== null && active.ruleVersion > runningRuleVersion) return "newer_rule";
  if (planned.kind === "none" && (active.sourceDate ?? active.entryDate) < booksStart) return "before_books";
  return null;
}

export type KeyAction = "unchanged" | "insert" | "reverse_and_insert" | "reverse" | "issue" | "skip";

/** What the runner does for one key, given the active journal's content hash (null = none). */
export function decideAction(planned: PlannedOutcome, activeContentHash: string | null | undefined): KeyAction {
  const hasActive = activeContentHash !== undefined;
  switch (planned.kind) {
    case "journal":
      if (!hasActive) return "insert";
      return activeContentHash === planned.contentHash ? "unchanged" : "reverse_and_insert";
    case "issue":
      // Never un-post because of an issue (e.g. a mapping went missing): keep what is booked and
      // surface the issue.
      return "issue";
    case "none":
      return hasActive ? "reverse" : "skip";
  }
}
