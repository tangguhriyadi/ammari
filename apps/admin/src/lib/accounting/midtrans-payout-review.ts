import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  midtransPayoutAccountIssue,
  midtransPayoutCheckFailures,
  MIDTRANS_PAYOUT_EVENT,
  MIDTRANS_PAYOUT_ISSUES,
  MIDTRANS_PAYOUT_SOURCE_TYPE,
  type MidtransPayoutSnapshot,
} from "@ammari/accounting";
import { inReadCommitted } from "@ammari/accounting/ledger-write";
import { insertMidtransPayoutCoverage, MidtransPayoutActiveJournalError } from "@ammari/accounting/midtrans-payout/coverage";
import {
  ingestMidtransPayoutEmail,
  MidtransPayoutVerifyTimeoutError,
  type IngestMidtransPayoutInput,
  type IngestMidtransPayoutResult,
} from "@ammari/accounting/midtrans-payout/ingest";
import { MidtransPayoutReparseError, reparseMidtransPayoutEmail, type MidtransPayoutReparseOutcome } from "@ammari/accounting/midtrans-payout/reparse";
import { MidtransPayoutTemporaryError } from "@ammari/accounting/midtrans-payout/verify";
import { hasActiveMidtransPayoutJournal, loadMidtransPayoutSnapshots, loadPostingContext, lockMidtransPayout, postMidtransPayoutNow } from "@ammari/accounting/runner";
import {
  accountMappings,
  accounts,
  journalEntries,
  journalLines,
  MIDTRANS_PAYOUT_LIVE_STATUSES,
  midtransPayoutCoverage,
  midtransPayoutCoverageJournals,
  midtransPayoutEmails,
  midtransPayoutRejections,
  midtransPayoutSettings,
  postingIssues,
  type AccountType,
  type MidtransPayoutEmailStatus,
  type MidtransPayoutReviewReason,
} from "@ammari/db/schema";
import { errorLogFields, isPostgresConstraintViolation } from "@ammari/commerce/errors";
import { defaultDb, writeAuditLog, type Database, type Tx } from "@/lib/db";
import { ActionError, FieldError } from "@/lib/errors";
import { postingIssueMessage } from "./labels";
import {
  MAX_COVERAGE_JOURNALS,
  PAYOUT_EML_MAX_BYTES,
  PAYOUT_ID_PATTERN,
  PAYOUT_MESSAGES,
  PAYOUT_NOTE_MAX,
  PAYOUT_NOTE_MIN,
} from "./midtrans-payout-input";

// The staff writes of Akuntansi › Payout Midtrans (docs/plans/midtrans-payout-email.md §8). Callers check
// accounting.view + accounting.manage. Each write is ONE read-committed transaction whose FIRST lock is the
// per-payout advisory lock (§7 "Concurrency"), taken before any journal row, month or posting lock: the same order
// as the posting runner's beforeWrite hook, so neither can deadlock the other. The row is re-read under the lock and
// written with a conditional UPDATE … WHERE status = <expected> RETURNING. Callers run the W12 posting afterwards
// (runMidtransPayoutPosting).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const REMAINDER_ACCOUNT_TYPES: readonly AccountType[] = ["revenue", "other_income", "equity"];
const AUDIT_ENTITY = "midtrans_payout";

type EmailRow = Pick<
  typeof midtransPayoutEmails.$inferSelect,
  "id" | "payoutId" | "status" | "reviewReason" | "dkimExpired" | "remainderAccountCode" | "remainderAmount"
>;

const ROW_COLUMNS = {
  id: midtransPayoutEmails.id,
  payoutId: midtransPayoutEmails.payoutId,
  status: midtransPayoutEmails.status,
  reviewReason: midtransPayoutEmails.reviewReason,
  dkimExpired: midtransPayoutEmails.dkimExpired,
  remainderAccountCode: midtransPayoutEmails.remainderAccountCode,
  remainderAmount: midtransPayoutEmails.remainderAmount,
};

function requiredText(value: string, field: string, message: string): string {
  const trimmed = value.trim();
  if (trimmed.length < PAYOUT_NOTE_MIN || trimmed.length > PAYOUT_NOTE_MAX) throw new FieldError(field, message);
  return trimmed;
}

/** The row's payout id, read without a lock only to know which lock to take (a payout id never changes). */
async function payoutIdOf(db: Database, emailId: string): Promise<string | null> {
  if (!UUID.test(emailId)) throw new ActionError(PAYOUT_MESSAGES.notFound);
  const [row] = await db.select({ payoutId: midtransPayoutEmails.payoutId }).from(midtransPayoutEmails).where(eq(midtransPayoutEmails.id, emailId));
  if (!row) throw new ActionError(PAYOUT_MESSAGES.notFound);
  return row.payoutId;
}

async function lockedRow(tx: Tx, emailId: string): Promise<EmailRow> {
  const [row] = await tx.select(ROW_COLUMNS).from(midtransPayoutEmails).where(eq(midtransPayoutEmails.id, emailId)).for("update");
  if (!row) throw new ActionError(PAYOUT_MESSAGES.notFound);
  return row;
}

async function updateRow(tx: Tx, row: EmailRow, values: Partial<typeof midtransPayoutEmails.$inferInsert>): Promise<void> {
  const updated = await tx
    .update(midtransPayoutEmails)
    .set(values)
    .where(and(eq(midtransPayoutEmails.id, row.id), eq(midtransPayoutEmails.status, row.status)))
    .returning({ id: midtransPayoutEmails.id });
  if (updated.length === 0) throw new ActionError(PAYOUT_MESSAGES.changed);
}

/** Closes the payout's open W12 issues (a rejected payout has no further events of its own). */
async function resolvePayoutIssues(tx: Tx, payoutId: string): Promise<void> {
  await tx
    .update(postingIssues)
    .set({ resolvedAt: sql`greatest(now(), ${postingIssues.firstSeenAt})` })
    .where(and(eq(postingIssues.sourceType, MIDTRANS_PAYOUT_SOURCE_TYPE), eq(postingIssues.sourceId, payoutId), eq(postingIssues.sourceEvent, MIDTRANS_PAYOUT_EVENT), isNull(postingIssues.resolvedAt)));
}

// ---------- "Bukukan setelah dicek" ----------

export type MidtransPayoutApprovalPlan =
  | {
      ok: true;
      /** Whole rupiah the owner must assign to another account (gross − refund − open 1-1301), 0 when none. */
      remainder: number;
      /** What the approval waives, in the words of the posting issues. */
      waived: string[];
    }
  | { ok: false; message: string };

/** Whether "Bukukan setelah dicek" applies to a row, and with which remainder (§8). Shared by the detail page (to
 * offer the button) and the write (under the lock). The candidate approved row must pass every check W12 will run:
 * approval only ever waives c4, c7, the conflict hold and, through the remainder, c6. */
export function midtransPayoutApprovalPlan(
  row: { status: MidtransPayoutEmailStatus; reviewReason: MidtransPayoutReviewReason | null },
  snapshot: MidtransPayoutSnapshot | null,
  context: Parameters<typeof midtransPayoutAccountIssue>[0],
): MidtransPayoutApprovalPlan {
  const refuse = (message: string): MidtransPayoutApprovalPlan => ({ ok: false, message });
  if (row.status === "needs_review" && row.reviewReason === "parse_failed") return refuse(PAYOUT_MESSAGES.parseFailed);
  if (!["pending", "approved", "voided", "needs_review"].includes(row.status) || !snapshot) return refuse(PAYOUT_MESSAGES.notApprovable);
  const { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen } = snapshot;
  if (grossSen === null || mdrSen === null || transactionFeeSen === null || refundSen === null || transferFeeSen === null || netSen === null) {
    return refuse(PAYOUT_MESSAGES.parseFailed);
  }
  if (snapshot.hasActiveJournal) return refuse(PAYOUT_MESSAGES.activeJournal);
  // A rejected payout id never posts (eligibility, 0074 guard); never offer an approval that could not post either.
  if (snapshot.ownerRejected) return refuse(PAYOUT_MESSAGES.notApprovable);
  const amounts = { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen };
  const facts = midtransPayoutCheckFailures({ ...snapshot, status: "pending", remainderAccountCode: null, remainderAmount: null }, amounts);
  if (row.status === "pending" && facts.length === 0) return refuse(PAYOUT_MESSAGES.nothingToApprove);

  const wholeRupiah = grossSen % 100 === 0 && refundSen % 100 === 0;
  const afterRefund = wholeRupiah ? (grossSen - refundSen) / 100 : 0;
  const remainder = wholeRupiah ? Math.max(0, afterRefund - snapshot.openReceivable) : 0;
  if (remainder > 0 && snapshot.openReceivable < 0) return refuse(PAYOUT_MESSAGES.negativeReceivable);
  const candidate: MidtransPayoutSnapshot = {
    ...snapshot,
    status: "approved",
    reviewedByStaffUserId: snapshot.reviewedByStaffUserId ?? "candidate",
    remainderAccountCode: null,
    remainderAmount: remainder > 0 ? remainder : null,
  };
  const [blocking] = midtransPayoutCheckFailures(candidate, amounts);
  const accountIssue = blocking ? null : midtransPayoutAccountIssue(context);
  const held = blocking ? { issueCode: blocking.code, details: { payoutId: snapshot.payoutId, ...blocking.details } } : accountIssue;
  if (held) return refuse(`${PAYOUT_MESSAGES.notApprovable} ${postingIssueMessage(held.issueCode, held.details)}`);
  const waived = facts.filter((failure) => failure.code !== MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen).map((failure) => failure.code);
  return { ok: true, remainder, waived };
}

export interface ApproveMidtransPayoutInput {
  emailId: string;
  note: string;
  /** Required when there is a remainder; ignored otherwise. */
  remainderAccountCode: string | null;
  /** The remainder the page showed: a different one now is refused, never silently booked. */
  expectedRemainder: number;
  /** The failing checks the page showed as waived by this approval (issue codes). A check that fails now but was not
   * shown is refused: the owner never approves a failure they did not see. */
  expectedWaived: string[];
}

export async function approveMidtransPayout(input: ApproveMidtransPayoutInput, actorStaffUserId: string, db: Database = defaultDb, now: Date = new Date()) {
  const note = requiredText(input.note, "note", PAYOUT_MESSAGES.note);
  const payoutId = await payoutIdOf(db, input.emailId);
  if (payoutId === null) throw new ActionError(PAYOUT_MESSAGES.parseFailed);
  return inReadCommitted(db, async (tx) => {
    await lockMidtransPayout(tx, payoutId);
    const row = await lockedRow(tx, input.emailId);
    const snapshot = (await loadMidtransPayoutSnapshots(tx, { payoutId })).find((candidate) => candidate.id === row.id) ?? null;
    const plan = midtransPayoutApprovalPlan(row, snapshot, await loadPostingContext(tx));
    if (!plan.ok) throw new ActionError(plan.message);
    if (plan.remainder !== input.expectedRemainder) throw new ActionError(PAYOUT_MESSAGES.remainderChanged);
    if (plan.waived.some((code) => !input.expectedWaived.includes(code))) throw new ActionError(PAYOUT_MESSAGES.checksChanged);
    let remainderAccountCode: string | null = null;
    if (plan.remainder > 0) {
      if (!input.remainderAccountCode) throw new FieldError("remainderAccountCode", PAYOUT_MESSAGES.remainderRequired);
      const [account] = await tx
        .select({ code: accounts.code })
        .from(accounts)
        .where(and(eq(accounts.code, input.remainderAccountCode), eq(accounts.isActive, true), eq(accounts.isHeader, false), inArray(accounts.type, [...REMAINDER_ACCOUNT_TYPES])));
      if (!account) throw new FieldError("remainderAccountCode", PAYOUT_MESSAGES.remainderAccount);
      remainderAccountCode = account.code;
    }
    const after = {
      status: "approved" as const,
      reviewedByStaffUserId: actorStaffUserId,
      reviewedAt: now,
      reviewNote: note,
      remainderAccountCode,
      remainderAmount: remainderAccountCode ? plan.remainder : null,
    };
    await updateRow(tx, row, after);
    await writeAuditLog(tx, { actorStaffUserId, action: "approve", entityType: AUDIT_ENTITY, entityId: payoutId, before: row, after: { ...after, emailId: row.id, waived: plan.waived } });
    return { payoutId };
  });
}

// ---------- "Batalkan pembukuan" ----------

export interface VoidMidtransPayoutResult {
  payoutId: string;
  /** The payout had an active W12 journal when it was voided. */
  hadJournal: boolean;
  /** Its reversing journal was written in the same transaction as the void. */
  reversed: boolean;
}

/** "Batalkan pembukuan" (§6.5). The reversing journal is written in the SAME transaction as the void, through the
 * runner's own plan-and-write for this one key (postMidtransPayoutNow), after the per-payout lock: the lock order of a
 * posting run ("payout → posting key → month"). So success is only ever reported once the reversal exists; if it
 * cannot be written, the void rolls back with it. The one exception is the runner's guard (a journal from a newer
 * rule version, or dated before the books start), which a run leaves alone too: then `reversed` is false. */
export async function voidMidtransPayout(input: { emailId: string; reason: string }, actorStaffUserId: string, db: Database = defaultDb, now: Date = new Date()): Promise<VoidMidtransPayoutResult> {
  const reason = requiredText(input.reason, "reason", PAYOUT_MESSAGES.reason);
  const payoutId = await payoutIdOf(db, input.emailId);
  if (payoutId === null) throw new ActionError(PAYOUT_MESSAGES.notVoidable);
  return inReadCommitted(db, async (tx) => {
    await lockMidtransPayout(tx, payoutId);
    const row = await lockedRow(tx, input.emailId);
    const booked = await hasActiveMidtransPayoutJournal(tx, payoutId);
    if (!(row.status === "approved" || (row.status === "pending" && booked))) throw new ActionError(PAYOUT_MESSAGES.notVoidable);
    const after = { status: "voided" as const, voidedByStaffUserId: actorStaffUserId, voidedAt: now, voidReason: reason };
    await updateRow(tx, row, after);
    const posted = await postMidtransPayoutNow(tx, payoutId);
    const reversed = posted.reversed > 0;
    await writeAuditLog(tx, { actorStaffUserId, action: "void", entityType: AUDIT_ENTITY, entityId: payoutId, before: row, after: { ...after, emailId: row.id, reversed } });
    return { payoutId, hadJournal: booked, reversed };
  });
}

// ---------- "Tolak" ----------

/** The owner discards an email that was never booked (owner decision 6 Dec 2026: the rejection applies to the PAYOUT
 * ID, not to one copy). A row with a payout id becomes `duplicate` with reason `owner_rejected` (`rejected` cannot
 * carry parsed values) and the payout id is recorded in midtrans_payout_rejections: every later copy is stored as
 * `duplicate` / owner_rejected and never posts until "Batalkan tolakan". A row without a payout id (its parse found
 * none) becomes `rejected`, also when its signature had expired (0074 allows exactly that). Listed under "Ditolak". */
export async function rejectMidtransPayout(input: { emailId: string; reason: string }, actorStaffUserId: string, db: Database = defaultDb) {
  const reason = requiredText(input.reason, "reason", PAYOUT_MESSAGES.reason);
  const payoutId = await payoutIdOf(db, input.emailId);
  return inReadCommitted(db, async (tx) => {
    if (payoutId !== null) await lockMidtransPayout(tx, payoutId);
    const row = await lockedRow(tx, input.emailId);
    if (row.status !== "pending" && row.status !== "needs_review") throw new ActionError(PAYOUT_MESSAGES.notRejectable);
    if (payoutId !== null && (await hasActiveMidtransPayoutJournal(tx, payoutId))) throw new ActionError(PAYOUT_MESSAGES.activeJournal);
    const after =
      payoutId === null
        ? { status: "rejected" as const, rejectReason: "owner_rejected", reviewReason: null, parseProblems: null }
        : { status: "duplicate" as const, rejectReason: "owner_rejected" };
    await updateRow(tx, row, after);
    if (payoutId !== null) {
      await tx.insert(midtransPayoutRejections).values({ payoutId, reason, rejectedByStaffUserId: actorStaffUserId }).onConflictDoNothing();
      await resolvePayoutIssues(tx, payoutId);
    }
    await writeAuditLog(tx, { actorStaffUserId, action: "reject", entityType: AUDIT_ENTITY, entityId: payoutId ?? row.id, before: row, after: { ...after, reason, emailId: row.id } });
    return { payoutId };
  });
}

// ---------- "Batalkan tolakan" ----------

export interface UnrejectMidtransPayoutResult {
  payoutId: string;
  /** The status this copy went back to, or null when it could not (another live row, or its raw email purged). */
  restored: MidtransPayoutEmailStatus | null;
}

/** Lifts the owner's rejection of a payout id (accounting.manage, reason required, audited). From one rejected copy:
 * the rejection row is deleted, and that copy goes back to what ingest would have stored for it (manual when the
 * payout is covered, needs_review for a parse failure or an expired signature, else pending), unless the payout
 * already has a live row or the copy's raw email was purged by retention (the owner then uploads the email again).
 * Every other rejected copy stays `duplicate`. Under the per-payout lock, like every write here. */
export async function unrejectMidtransPayout(input: { emailId: string; reason: string }, actorStaffUserId: string, db: Database = defaultDb): Promise<UnrejectMidtransPayoutResult> {
  const reason = requiredText(input.reason, "reason", PAYOUT_MESSAGES.reason);
  const payoutId = await payoutIdOf(db, input.emailId);
  if (payoutId === null) throw new ActionError(PAYOUT_MESSAGES.notUnrejectable);
  return inReadCommitted(db, async (tx) => {
    await lockMidtransPayout(tx, payoutId);
    const [row] = await tx
      .select({ ...ROW_COLUMNS, rejectReason: midtransPayoutEmails.rejectReason, hasParseProblems: sql<boolean>`${midtransPayoutEmails.parseProblems} is not null`, hasRaw: sql<boolean>`${midtransPayoutEmails.rawMime} is not null` })
      .from(midtransPayoutEmails)
      .where(eq(midtransPayoutEmails.id, input.emailId))
      .for("update");
    if (!row) throw new ActionError(PAYOUT_MESSAGES.notFound);
    if (row.status !== "duplicate" || row.rejectReason !== "owner_rejected") throw new ActionError(PAYOUT_MESSAGES.notUnrejectable);
    const [rejection] = await tx.delete(midtransPayoutRejections).where(eq(midtransPayoutRejections.payoutId, payoutId)).returning();
    if (!rejection) throw new ActionError(PAYOUT_MESSAGES.notRejected);

    const [live] = await tx
      .select({ id: midtransPayoutEmails.id })
      .from(midtransPayoutEmails)
      .where(and(eq(midtransPayoutEmails.payoutId, payoutId), inArray(midtransPayoutEmails.status, [...MIDTRANS_PAYOUT_LIVE_STATUSES])));
    let restored: MidtransPayoutEmailStatus | null = null;
    if (!live && row.hasRaw) {
      const covered = (await tx.select({ payoutId: midtransPayoutCoverage.payoutId }).from(midtransPayoutCoverage).where(eq(midtransPayoutCoverage.payoutId, payoutId))).length > 0;
      // The same choice as ingest: an expired signature is never `pending` (§4.3).
      const status: MidtransPayoutEmailStatus = covered ? "manual" : row.hasParseProblems || row.dkimExpired ? "needs_review" : "pending";
      const reviewReason: MidtransPayoutReviewReason | null = row.hasParseProblems ? "parse_failed" : status === "needs_review" ? "dkim_expired" : null;
      await updateRow(tx, row, { status, rejectReason: null, reviewReason });
      restored = status;
    }
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "unreject",
      entityType: AUDIT_ENTITY,
      entityId: payoutId,
      before: { rejection: { reason: rejection.reason, rejectedByStaffUserId: rejection.rejectedByStaffUserId, rejectedAt: rejection.rejectedAt } },
      after: { reason, emailId: row.id, restored },
    });
    return { payoutId, restored };
  });
}

// ---------- "Tandai sudah dicatat manual" / "Tandai payout manual" / "Tandai menutup payout Midtrans" ----------

export interface MarkMidtransPayoutManualInput {
  /** From a row's page: that row must still be the payout's live row. */
  emailId?: string | null;
  /** From the list or a journal's page: the typed payout id (ignored when emailId is given). */
  payoutId?: string | null;
  entryNos: string[];
  note: string;
  /** "Tetap tandai" although no picked journal touches 1-1301 or the payout bank account. */
  acknowledgeNoPayoutAccount: boolean;
}

/** The accounts a payout's hand-made journals are expected to touch: 1-1301 and the payout bank account. */
export async function midtransPayoutAccountCodes(db: Database = defaultDb): Promise<string[]> {
  const [receivable, mapped] = await Promise.all([
    db.select({ code: accounts.code }).from(accounts).where(eq(accounts.systemKey, "receivable.midtrans")),
    db.select({ code: accountMappings.accountCode }).from(accountMappings).where(eq(accountMappings.mappingKey, "cash.midtrans_payout")),
  ]);
  return [...receivable, ...mapped].map((row) => row.code);
}

export async function markMidtransPayoutManual(input: MarkMidtransPayoutManualInput, actorStaffUserId: string, db: Database = defaultDb) {
  const note = requiredText(input.note, "note", PAYOUT_MESSAGES.note);
  const entryNos = [...new Set(input.entryNos)];
  if (entryNos.length < 1 || entryNos.length > MAX_COVERAGE_JOURNALS) throw new FieldError("entryNos", PAYOUT_MESSAGES.journalsRequired);
  let payoutId: string;
  if (input.emailId) {
    const rowPayoutId = await payoutIdOf(db, input.emailId);
    if (rowPayoutId === null) throw new ActionError(PAYOUT_MESSAGES.noPayoutId);
    payoutId = rowPayoutId;
  } else {
    payoutId = (input.payoutId ?? "").trim().toUpperCase();
    if (!PAYOUT_ID_PATTERN.test(payoutId)) throw new FieldError("payoutId", PAYOUT_MESSAGES.payoutId);
  }

  try {
    return await inReadCommitted(db, async (tx) => {
      await lockMidtransPayout(tx, payoutId);
      const [live] = await tx
        .select(ROW_COLUMNS)
        .from(midtransPayoutEmails)
        .where(and(eq(midtransPayoutEmails.payoutId, payoutId), inArray(midtransPayoutEmails.status, [...MIDTRANS_PAYOUT_LIVE_STATUSES])))
        .for("update");
      if (input.emailId && live?.id !== input.emailId) throw new ActionError(PAYOUT_MESSAGES.notMarkable);
      if (await hasActiveMidtransPayoutJournal(tx, payoutId)) throw new ActionError(PAYOUT_MESSAGES.activeJournal);

      const found = await tx
        .select({ id: journalEntries.id, entryNo: journalEntries.entryNo, kind: journalEntries.kind, reversedById: journalEntries.reversedByEntryId })
        .from(journalEntries)
        .where(inArray(journalEntries.entryNo, entryNos));
      for (const entryNo of entryNos) {
        const journal = found.find((candidate) => candidate.entryNo === entryNo);
        if (!journal) throw new FieldError("entryNos", `Jurnal ${entryNo} tidak ditemukan.`);
        if (journal.kind !== "manual") throw new FieldError("entryNos", `${entryNo} bukan jurnal manual.`);
        if (journal.reversedById !== null) throw new FieldError("entryNos", `${entryNo} sudah dibalik atau diubah. Pakai jurnal yang masih aktif.`);
      }

      const linked = await tx
        .select({ journalEntryId: midtransPayoutCoverageJournals.journalEntryId })
        .from(midtransPayoutCoverageJournals)
        .where(eq(midtransPayoutCoverageJournals.payoutId, payoutId));
      const linkedIds = new Set(linked.map((link) => link.journalEntryId));
      const added = found.filter((journal) => !linkedIds.has(journal.id));
      if (added.length === 0 && (!live || live.status === "manual")) throw new FieldError("entryNos", PAYOUT_MESSAGES.alreadyManual);
      if (linkedIds.size + added.length > MAX_COVERAGE_JOURNALS) throw new FieldError("entryNos", PAYOUT_MESSAGES.tooManyJournals);

      if (!input.acknowledgeNoPayoutAccount) {
        const expected = await midtransPayoutAccountCodes(tx);
        const touching = await tx
          .select({ entryId: journalLines.entryId })
          .from(journalLines)
          .where(and(inArray(journalLines.entryId, found.map((journal) => journal.id)), inArray(journalLines.accountCode, expected)))
          .limit(1);
        if (touching.length === 0) throw new FieldError("acknowledge", PAYOUT_MESSAGES.noPayoutAccount);
      }

      await insertMidtransPayoutCoverage(tx, { payoutId, note, markedByStaffUserId: actorStaffUserId });
      if (added.length > 0) {
        await tx
          .insert(midtransPayoutCoverageJournals)
          .values(added.map((journal) => ({ payoutId, journalEntryId: journal.id })))
          .onConflictDoNothing();
      }
      // The remainder belongs to an approval's journal; a hand-booked payout keeps none.
      if (live && live.status !== "manual") await updateRow(tx, live, { status: "manual", remainderAccountCode: null, remainderAmount: null });
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "mark_manual",
        entityType: AUDIT_ENTITY,
        entityId: payoutId,
        before: live ?? null,
        after: { note, journals: added.map((journal) => journal.entryNo), emailId: live?.id ?? null },
      });
      return { payoutId, emailId: live?.id ?? null };
    });
  } catch (error) {
    if (error instanceof MidtransPayoutActiveJournalError) throw new ActionError(PAYOUT_MESSAGES.activeJournal);
    // A reversal that committed between the read above and the link (0071's link guard).
    if (isPostgresConstraintViolation(error, "23514", ["midtrans_payout_coverage_journals_manual"])) throw new ActionError(PAYOUT_MESSAGES.changed);
    throw error;
  }
}

/** An unexpected failure of a write whose parameters hold the raw email or the destination account: only the
 * error's name and SQLSTATE leave (§9.2). The original is deliberately not attached as `cause`: a driver error's
 * message quotes its parameters, and Next logs causes too. */
function withoutParameters(what: string, error: unknown): Error {
  const { error: name, code } = errorLogFields(error);
  return new Error(`${what} failed: ${name}${typeof code === "string" ? `:${code}` : ""}`);
}

// ---------- "Baca ulang email" ----------

const REPARSE_MESSAGES: Record<MidtransPayoutReparseError["code"], string> = {
  not_found: PAYOUT_MESSAGES.notFound,
  not_reparsable: PAYOUT_MESSAGES.notReparsable,
  raw_purged: PAYOUT_MESSAGES.rawGone,
  payout_id_changed: PAYOUT_MESSAGES.reparsePayoutIdChanged,
  owner_rejected: PAYOUT_MESSAGES.reparseRejected,
  would_lose_parse: PAYOUT_MESSAGES.reparseWouldLoseParse,
  changed: PAYOUT_MESSAGES.changed,
};

/** Parses a stored needs_review/manual email again after a parser fix (@ammari/accounting/midtrans-payout/reparse),
 * under the per-payout lock, audited in the same transaction. A covered payout stays `manual` and a rejected one is
 * refused, so neither ever posts; an uncovered one that now parses goes where ingest would have put it (pending, or
 * needs_review for an expired signature). The audit row and the result carry statuses and codes only: never an
 * amount, a name or an account digit. */
export async function reparseMidtransPayoutEmailForStaff(
  input: { emailId: string },
  actorStaffUserId: string,
  db: Database = defaultDb,
): Promise<MidtransPayoutReparseOutcome> {
  if (!UUID.test(input.emailId)) throw new ActionError(PAYOUT_MESSAGES.notFound);
  try {
    return await reparseMidtransPayoutEmail(db, input.emailId, {
      onReparsed: async (tx, outcome) => {
        await writeAuditLog(tx, {
          actorStaffUserId,
          action: "reparse_email",
          entityType: AUDIT_ENTITY,
          entityId: outcome.payoutId ?? outcome.emailId,
          before: outcome.before,
          after: { ...outcome.after, parsed: outcome.parsed, emailId: outcome.emailId },
        });
      },
    });
  } catch (error) {
    if (error instanceof MidtransPayoutReparseError) throw new ActionError(REPARSE_MESSAGES[error.code]);
    throw withoutParameters("midtrans payout re-parse", error);
  }
}

// ---------- "Pengaturan rekening tujuan" ----------

export interface MidtransPayoutSettingsInput {
  bankName: string;
  accountName: string;
  accountLast4: string;
}

export async function saveMidtransPayoutSettings(input: MidtransPayoutSettingsInput, actorStaffUserId: string, db: Database = defaultDb) {
  const bankName = input.bankName.trim();
  const accountName = input.accountName.trim().replace(/\s+/g, " ");
  const accountLast4 = input.accountLast4.trim();
  if (bankName === "" || bankName.length > 200) throw new FieldError("bankName", PAYOUT_MESSAGES.bankName);
  if (accountName === "" || accountName.length > 200) throw new FieldError("accountName", PAYOUT_MESSAGES.accountName);
  if (!/^\d{4}$/.test(accountLast4)) throw new FieldError("accountLast4", PAYOUT_MESSAGES.last4);
  const values = { bankName, accountName, accountLast4, updatedByStaffUserId: actorStaffUserId };
  try {
    await inReadCommitted(db, async (tx) => {
      const [before] = await tx
        .select({ bankName: midtransPayoutSettings.bankName, accountName: midtransPayoutSettings.accountName, accountLast4: midtransPayoutSettings.accountLast4 })
        .from(midtransPayoutSettings)
        .for("update");
      await tx.insert(midtransPayoutSettings).values(values).onConflictDoUpdate({ target: midtransPayoutSettings.id, set: values });
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "update",
        entityType: "midtrans_payout_settings",
        entityId: "midtrans_payout_settings",
        before: before ?? null,
        after: { bankName, accountName, accountLast4 },
      });
    });
  } catch (error) {
    throw withoutParameters("midtrans payout settings save", error);
  }
}

// ---------- "Unggah email (.eml)" ----------

const UPLOAD_VERIFY_TIMEOUT_MS = 8_000;

/** The same verify → parse → store as the Worker endpoint (§3.3 "The upload path"), with the staff session as the
 * authorization: no HMAC and no rate limit, the same 512 KiB cap and idempotency. */
export async function uploadMidtransPayoutEmail(
  raw: Buffer,
  actorStaffUserId: string,
  options: { db?: Database; resolver?: IngestMidtransPayoutInput["resolver"]; now?: Date } = {},
): Promise<IngestMidtransPayoutResult> {
  const db = options.db ?? defaultDb;
  if (raw.length === 0) throw new FieldError("file", PAYOUT_MESSAGES.emlRequired);
  if (raw.length > PAYOUT_EML_MAX_BYTES) throw new FieldError("file", PAYOUT_MESSAGES.emlTooLarge);
  let result: IngestMidtransPayoutResult;
  try {
    result = await ingestMidtransPayoutEmail(db, {
      raw,
      route: "upload",
      uploadedByStaffUserId: actorStaffUserId,
      resolver: options.resolver,
      now: options.now,
      verifyTimeoutMs: UPLOAD_VERIFY_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof MidtransPayoutVerifyTimeoutError || error instanceof MidtransPayoutTemporaryError) throw new ActionError(PAYOUT_MESSAGES.verifyRetry);
    throw withoutParameters("midtrans payout upload", error);
  }
  if (result.id !== null) {
    await writeAuditLog(db, { actorStaffUserId, action: "upload_email", entityType: AUDIT_ENTITY, entityId: result.id, after: { status: result.status } });
  }
  return result;
}
