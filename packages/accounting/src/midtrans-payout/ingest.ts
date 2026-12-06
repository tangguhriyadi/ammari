import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  MIDTRANS_PAYOUT_LIVE_STATUSES,
  midtransPayoutCoverage,
  midtransPayoutEmails,
  midtransPayoutRejections,
  type MidtransPayoutEmailStatus,
  type MidtransPayoutReviewReason,
  type MidtransPayoutIngestRoute,
} from "@ammari/db/schema";
import type { DNSResolver } from "mailauth";
import { getBooksStart } from "../books-start";
import { inReadCommitted, type Database, type Tx } from "../ledger-write";
import { parseMidtransPayoutEmail, type MidtransPayoutFields } from "./parse";
import { isMidtransDomain, verifyMidtransPayoutEmail, type MidtransPayoutRejectReason } from "./verify";

// Ingest of one Midtrans "Payout Request" email (docs/plans/midtrans-payout-email.md §3.3 steps 5–6, §5.2, §5.4,
// §7), shared by the Worker endpoint and the "Unggah email (.eml)" upload (Session 3/5). verify → parse →
// coverage → store:
//   - verify (§4) and parse (§5) run first, outside the transaction: verification makes DNS queries, which must
//     never hold a database connection and lock open. A temporary DNS failure throws
//     MidtransPayoutTemporaryError (from ./verify) and stores nothing, so the same bytes can be sent again.
//   - coverage and store run in ONE read-committed transaction under the per-payout advisory lock that
//     "Tandai sudah dicatat manual", approve, void, the runner and the 0071 journal guard all take (§7
//     "Concurrency"), so a coverage row written concurrently is either seen here or written after this row.
//   - an email whose Midtrans signature is only past its x= expiry (verify's `authenticated_expired`, §4.3) is
//     stored with dkim_expired = true and is never `pending`: `needs_review` with review_reason `dkim_expired`
//     ("Perlu dicek", only the owner's "Bukukan setelah dicek" can post it), `manual` when covered, or
//     `needs_review` / `parse_failed` when its parse also failed.
//   - no check-then-write: the row goes in with INSERT … ON CONFLICT DO NOTHING RETURNING (raw_sha256 unique,
//     and the partial unique "one live row per payout id"). Only when nothing was inserted does it look at
//     which constraint held it back:
//       * same raw_sha256         → the identical email again: `duplicate` (same_email), no new row;
//       * a live row for the payout → a different email for the same payout: stored as status `duplicate`
//         with reject_reason `payout_duplicate` (same parsed values) or `payout_conflict` (they differ; the
//         W12 rule then holds the live row, §7).
//   - a payout id the owner rejected ("Tolak", midtrans_payout_rejections, 0074; owner decision 6 Dec 2026: the
//     rejection applies to the payout id, not one copy): every copy is stored as `duplicate` with reject_reason
//     `owner_rejected`, checked under the same lock, and never posts until "Batalkan tolakan" lifts it.
// The result never carries parsed values (§3.3 step 6); callers log only id, payout id, status and codes.

export interface IngestMidtransPayoutInput {
  raw: Buffer;
  route: MidtransPayoutIngestRoute;
  /** Required for the upload route (the staff user who uploaded the .eml), absent for the Worker. */
  uploadedByStaffUserId?: string | null;
  /** Test seam: a stubbed DNS resolver. */
  resolver?: DNSResolver;
  now?: Date;
  /** Overall limit on verification (every DKIM key lookup included, §3.3 carry-over). Past it the call throws
   * MidtransPayoutVerifyTimeoutError and stores nothing; the caller answers with a retryable error. Unset: no
   * overall limit (the default resolver still times out each lookup). */
  verifyTimeoutMs?: number;
  /** Called once with the verdict, after verification and before anything is stored. A throw stops the ingest
   * with nothing stored and propagates (the endpoint's per-verdict rate limit, so junk that fails DKIM never
   * spends the budget of authenticated emails). */
  admit?: (verdict: MidtransPayoutAdmissionVerdict) => Promise<void>;
}

/** "authenticated": a Midtrans signature verified (fresh or dkim_expired), whatever the later rules say.
 * "rejected": no acceptable Midtrans signature at all (junk). */
export type MidtransPayoutAdmissionVerdict = "authenticated" | "rejected";

/** Verification did not finish within `verifyTimeoutMs`. Not a verdict: nothing is stored and the same bytes
 * can be sent again. */
export class MidtransPayoutVerifyTimeoutError extends Error {
  readonly code = "verify_timeout";
  readonly retryable = true;
  constructor(timeoutMs: number) {
    super(`Midtrans payout email verification did not finish within ${timeoutMs} ms; retry later`);
    this.name = "MidtransPayoutVerifyTimeoutError";
  }
}

export type MidtransPayoutDuplicateReason = "same_email" | "payout_duplicate" | "payout_conflict";

export type IngestMidtransPayoutResult =
  | { status: "rejected"; id: string; reason: MidtransPayoutRejectReason }
  | { status: "needs_review"; id: string; payoutId: string | null; reason: MidtransPayoutReviewReason }
  | { status: "pending"; id: string; payoutId: string }
  | { status: "manual"; id: string; payoutId: string }
  /** The identical bytes again: no row is added. `existingStatus` is the stored row's status, so a re-send of
   * an email that was `rejected` (a stored verdict is never re-evaluated) is visible as such, not as success. */
  | {
      status: "duplicate";
      reason: "same_email";
      id: null;
      existingId: string;
      existingStatus: MidtransPayoutEmailStatus;
      /** The stored row's reject_reason (e.g. owner_rejected for a copy of a rejected payout), null when live. */
      existingRejectReason: string | null;
      payoutId: string | null;
    }
  /** A different email for a payout that already has a live row: stored as a new `duplicate` row (`id`).
   * `payout_conflict` (the values differ) holds the live row in W12 and must be surfaced, not treated as noise. */
  | { status: "duplicate"; reason: "payout_duplicate" | "payout_conflict"; id: string; existingId: string; payoutId: string }
  /** A copy of a payout the owner rejected: stored as a new `duplicate` row, never posted, no live row exists. */
  | { status: "duplicate"; reason: "owner_rejected"; id: string; existingId: null; payoutId: string };

type NewRow = typeof midtransPayoutEmails.$inferInsert;

export async function ingestMidtransPayoutEmail(db: Database, input: IngestMidtransPayoutInput): Promise<IngestMidtransPayoutResult> {
  const uploadedBy = input.uploadedByStaffUserId ?? null;
  if ((input.route === "upload") !== (uploadedBy !== null)) {
    throw new Error(`ingestMidtransPayoutEmail: route ${input.route} ${input.route === "upload" ? "requires" : "must not have"} an uploader`);
  }
  const now = input.now ?? new Date();
  const booksStart = await getBooksStart(db);
  const verified = await withDeadline(verifyMidtransPayoutEmail(input.raw, { resolver: input.resolver, now, booksStart }), input.verifyTimeoutMs);
  const rawSha256 = createHash("sha256").update(verified.message).digest("hex");

  // The identical bytes again (a replay, a sender retry after a lost answer) are answered as a duplicate before
  // the rate limit is charged, so replaying one genuine email can never spend the budget of the next one. This
  // read only skips the charge: the insert below stays atomic (ON CONFLICT) and handles a concurrent first copy.
  const [existing] = await db
    .select({ id: midtransPayoutEmails.id, status: midtransPayoutEmails.status, rejectReason: midtransPayoutEmails.rejectReason, payoutId: midtransPayoutEmails.payoutId })
    .from(midtransPayoutEmails)
    .where(eq(midtransPayoutEmails.rawSha256, rawSha256));
  if (existing) {
    return { status: "duplicate", reason: "same_email", id: null, existingId: existing.id, existingStatus: existing.status, existingRejectReason: existing.rejectReason, payoutId: existing.payoutId };
  }

  // "rejected" is only junk without any acceptable Midtrans signature; a genuine Midtrans email that fails a later
  // rule (From/Subject/Date) is charged like an authenticated one, so junk can never lock it out.
  await input.admit?.(verified.kind === "rejected" && verified.dkimDomain === null ? "rejected" : "authenticated");

  const base: NewRow = {
    ingestRoute: input.route,
    uploadedByStaffUserId: uploadedBy,
    rawSha256,
    rawMime: verified.message,
    authDetails: verified.authDetails,
    dkimDomain: verified.dkimDomain,
    dkimSelector: verified.dkimSelector,
    status: "rejected",
  };

  if (verified.kind === "rejected") {
    // Never parsed (§4.2: a rejected row's fields are not computed). With no Midtrans-domain DKIM signature at all
    // (dkim_missing, dkim_wrong_domain) the bytes are anyone's junk and are not kept (§9.3): the row holds only
    // raw_sha256 (idempotency), the reason and the allowlisted auth_details, and is stored as already purged.
    // When a d=…midtrans.com signature is present but failed (a key rotation, a body changed in forwarding), or
    // passed and a later rule failed, the bytes are kept for 90 days so the owner can diagnose it.
    const junk = !verified.authDetails.dkim.some((entry) => entry.domain !== null && isMidtransDomain(entry.domain));
    const row: NewRow = { ...base, status: "rejected", rejectReason: verified.reason, ...(junk ? { rawMime: null, rawPurgedAt: now } : {}) };
    return inReadCommitted(db, async (tx) => {
      const id = await insertIgnoringConflicts(tx, row);
      if (id !== null) return { status: "rejected", id, reason: verified.reason };
      return sameEmailOrThrow(tx, row);
    });
  }

  const parsed = parseMidtransPayoutEmail({ html: verified.email.html, text: verified.email.text });
  const payoutId = parsed.ok ? parsed.fields.payoutId : parsed.payoutId;
  const dkimExpired = verified.kind === "authenticated_expired";
  const authenticated: NewRow = {
    ...base,
    emailDate: verified.emailDate,
    messageId: verified.messageId,
    dkimExpired,
    payoutId,
    ...(parsed.ok ? fieldColumns(parsed.fields) : { reviewReason: "parse_failed" as const, parseProblems: parsed.problems }),
  };

  return inReadCommitted(db, async (tx) => {
    if (payoutId !== null) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`midtrans_payout:${payoutId}`}))`);
    }
    const covered =
      payoutId !== null &&
      (await tx.select({ payoutId: midtransPayoutCoverage.payoutId }).from(midtransPayoutCoverage).where(eq(midtransPayoutCoverage.payoutId, payoutId))).length > 0;
    if (payoutId !== null) {
      const [rejection] = await tx.select({ payoutId: midtransPayoutRejections.payoutId }).from(midtransPayoutRejections).where(eq(midtransPayoutRejections.payoutId, payoutId));
      if (rejection) {
        const id = await insertIgnoringConflicts(tx, { ...authenticated, status: "duplicate", rejectReason: "owner_rejected" });
        if (id === null) return sameEmailOrThrow(tx, authenticated);
        return { status: "duplicate", reason: "owner_rejected", id, existingId: null, payoutId };
      }
    }
    // An expired signature is never `pending` (§4.3): it waits for the owner's review.
    const status: MidtransPayoutEmailStatus = covered ? "manual" : parsed.ok && !dkimExpired ? "pending" : "needs_review";
    const reviewReason: MidtransPayoutReviewReason | null = !parsed.ok ? "parse_failed" : status === "needs_review" ? "dkim_expired" : null;
    const row: NewRow = { ...authenticated, status, ...(reviewReason === "dkim_expired" ? { reviewReason } : {}) };

    const id = await insertIgnoringConflicts(tx, row);
    if (id !== null) {
      if (status === "needs_review") return { status, id, payoutId, reason: reviewReason! };
      return { status: status as "pending" | "manual", id, payoutId: payoutId! };
    }

    // Held back by a unique constraint: which one?
    const [same] = await tx
      .select({ id: midtransPayoutEmails.id, status: midtransPayoutEmails.status, rejectReason: midtransPayoutEmails.rejectReason, payoutId: midtransPayoutEmails.payoutId })
      .from(midtransPayoutEmails)
      .where(eq(midtransPayoutEmails.rawSha256, row.rawSha256));
    if (same) return { status: "duplicate", reason: "same_email", id: null, existingId: same.id, existingStatus: same.status, existingRejectReason: same.rejectReason, payoutId: same.payoutId };
    if (payoutId === null) {
      throw new Error("midtrans payout ingest: insert conflicted, but no row has this raw_sha256 and there is no payout id");
    }

    const [live] = await tx
      .select()
      .from(midtransPayoutEmails)
      .where(and(eq(midtransPayoutEmails.payoutId, payoutId), inArray(midtransPayoutEmails.status, [...MIDTRANS_PAYOUT_LIVE_STATUSES])));
    if (!live) {
      throw new Error(`midtrans payout ingest: insert conflicted, but neither the raw_sha256 nor a live row for ${payoutId} exists`);
    }
    const reason: MidtransPayoutDuplicateReason = sameParsedValues(live, row) ? "payout_duplicate" : "payout_conflict";
    const duplicate: NewRow = { ...row, status: "duplicate", rejectReason: reason };
    const duplicateId = await insertIgnoringConflicts(tx, duplicate);
    if (duplicateId === null) {
      // The identical email committed by a concurrent request in the meantime.
      return sameEmailOrThrow(tx, row);
    }
    return { status: "duplicate", id: duplicateId, reason, existingId: live.id, payoutId };
  });
}

/** Races `promise` against a timer. The losing verification keeps running in the background until its own DNS
 * timeouts end; its result is dropped (Promise.race keeps a handler on it, so a late rejection is not unhandled). */
async function withDeadline<T>(promise: Promise<T>, timeoutMs: number | undefined): Promise<T> {
  if (timeoutMs === undefined) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MidtransPayoutVerifyTimeoutError(timeoutMs)), timeoutMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** INSERT … ON CONFLICT DO NOTHING RETURNING id, with no conflict target: it covers both raw_sha256 and the
 * partial unique index on payout_id (it waits for a concurrent conflicting insert to commit or roll back). */
async function insertIgnoringConflicts(tx: Tx, row: NewRow): Promise<string | null> {
  const [inserted] = await tx.insert(midtransPayoutEmails).values(row).onConflictDoNothing().returning({ id: midtransPayoutEmails.id });
  return inserted?.id ?? null;
}

async function sameEmailOrThrow(tx: Tx, row: NewRow): Promise<IngestMidtransPayoutResult> {
  const [same] = await tx
    .select({ id: midtransPayoutEmails.id, status: midtransPayoutEmails.status, rejectReason: midtransPayoutEmails.rejectReason, payoutId: midtransPayoutEmails.payoutId })
    .from(midtransPayoutEmails)
    .where(eq(midtransPayoutEmails.rawSha256, row.rawSha256));
  if (!same) throw new Error("midtrans payout ingest: insert conflicted, but no row has this raw_sha256");
  return { status: "duplicate", reason: "same_email", id: null, existingId: same.id, existingStatus: same.status, existingRejectReason: same.rejectReason, payoutId: same.payoutId };
}

/** The parsed columns of a row (also used by "Baca ulang email", ./reparse). */
export function fieldColumns(fields: MidtransPayoutFields) {
  return {
    grossSen: fields.grossSen,
    mdrSen: fields.mdrSen,
    transactionFeeSen: fields.transactionFeeSen,
    refundSen: fields.refundSen,
    transferFeeSen: fields.transferFeeSen,
    netSen: fields.netSen,
    destBankName: fields.destBankName,
    destAccountName: fields.destAccountName,
    destBranch: fields.destBranch,
    destAccountLast4: fields.destAccountLast4,
  };
}

const COMPARED = [
  "grossSen",
  "mdrSen",
  "transactionFeeSen",
  "refundSen",
  "transferFeeSen",
  "netSen",
  "destBankName",
  "destAccountName",
  "destBranch",
  "destAccountLast4",
] as const;

/** The same payout told twice: every parsed value equal. Both unparsed counts as the same (nothing to post
 * either way); parsed on one side only is a conflict. */
function sameParsedValues(live: typeof midtransPayoutEmails.$inferSelect, incoming: NewRow): boolean {
  return COMPARED.every((key) => (live[key] ?? null) === (incoming[key] ?? null));
}
