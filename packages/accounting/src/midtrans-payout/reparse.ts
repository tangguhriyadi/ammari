import "server-only";
import { and, eq } from "drizzle-orm";
import PostalMime from "postal-mime";
import {
  midtransPayoutCoverage,
  midtransPayoutEmails,
  midtransPayoutRejections,
  type MidtransPayoutEmailStatus,
  type MidtransPayoutReviewReason,
} from "@ammari/db/schema";
import { inReadCommitted, type Database, type Tx } from "../ledger-write";
import { lockMidtransPayout } from "../midtrans-payout-loaders";
import { fieldColumns } from "./ingest";
import { parseMidtransPayoutEmail, type MidtransPayoutParseResult } from "./parse";

// "Baca ulang email": re-parse an already-stored payout email after a parser fix (live test 6 Dec 2026: the real
// layout has an empty "Branch Name" and a full account number, so P784240377 landed in "Perlu dicek").
//
// The stored raw_mime is the message ingest already authenticated (verify's `message`: the top-level bytes, or the
// attached original of a forward-as-attachment), so it is only parsed again: no DKIM, no DNS, its verdict and
// dkim_expired flag stay as stored. Only `needs_review` and `manual` rows qualify (the only statuses a parse
// failure can sit in; pending/approved/voided are parsed, rejected/duplicate never post). The result follows the
// same choice as ingest, under the same per-payout lock and with a conditional UPDATE:
//   - a payout with a coverage row is `manual` (never posted: the 0071 guard refuses a W12 journal for it too);
//   - a payout id the owner rejected is refused outright (its rows are `duplicate` anyway);
//   - otherwise parsed and fresh → `pending` (W12 may post it, as if the email had arrived after the fix), parsed but
//     dkim_expired → `needs_review` / dkim_expired, still failing → `needs_review` / parse_failed with the new codes;
//   - a row that parsed before is never wiped by a parse that now fails (a parser regression): refused;
//   - the parse must yield the payout id the row already holds: a different (or newly found) id would bypass the
//     per-payout lock and the one-live-row index, so it is refused.
// The outcome carries codes and statuses only, never a parsed value.

export type MidtransPayoutReparseErrorCode = "not_found" | "not_reparsable" | "raw_purged" | "payout_id_changed" | "owner_rejected" | "would_lose_parse" | "changed";

export class MidtransPayoutReparseError extends Error {
  readonly code: MidtransPayoutReparseErrorCode;
  constructor(code: MidtransPayoutReparseErrorCode) {
    super(`midtrans payout re-parse refused: ${code}`);
    this.name = "MidtransPayoutReparseError";
    this.code = code;
  }
}

export interface MidtransPayoutReparseState {
  status: MidtransPayoutEmailStatus;
  reviewReason: MidtransPayoutReviewReason | null;
  parseProblems: string[] | null;
}

export interface MidtransPayoutReparseOutcome {
  emailId: string;
  payoutId: string | null;
  parsed: boolean;
  before: MidtransPayoutReparseState;
  after: MidtransPayoutReparseState;
}

export interface ReparseMidtransPayoutOptions {
  /** Runs inside the transaction after the update (the admin app's audit row), so both commit or neither. */
  onReparsed?: (tx: Tx, outcome: MidtransPayoutReparseOutcome) => Promise<void>;
}

const REPARSABLE: ReadonlySet<MidtransPayoutEmailStatus> = new Set(["needs_review", "manual"]);

/** Parses a stored (already authenticated) message's bodies, with the MIME limits verify uses. A structure the MIME
 * parser refuses reads as "no body". */
export async function parseStoredMidtransPayoutEmail(raw: Buffer): Promise<MidtransPayoutParseResult> {
  let email;
  try {
    email = await PostalMime.parse(raw, { forceRfc822Attachments: true, attachmentEncoding: "arraybuffer", maxNestingDepth: 50, maxPartCount: 500 });
  } catch {
    return { ok: false, problems: ["no_body"], payoutId: null };
  }
  return parseMidtransPayoutEmail({ html: email.html, text: email.text });
}

const UNPARSED = {
  grossSen: null,
  mdrSen: null,
  transactionFeeSen: null,
  refundSen: null,
  transferFeeSen: null,
  netSen: null,
  destBankName: null,
  destAccountName: null,
  destBranch: null,
  destAccountLast4: null,
} as const;

export async function reparseMidtransPayoutEmail(db: Database, emailId: string, options: ReparseMidtransPayoutOptions = {}): Promise<MidtransPayoutReparseOutcome> {
  // The payout id, read without a lock only to know which lock to take (a row's payout id never changes).
  const [pre] = await db.select({ payoutId: midtransPayoutEmails.payoutId }).from(midtransPayoutEmails).where(eq(midtransPayoutEmails.id, emailId));
  if (!pre) throw new MidtransPayoutReparseError("not_found");
  const payoutId = pre.payoutId;

  return inReadCommitted(db, async (tx) => {
    if (payoutId !== null) await lockMidtransPayout(tx, payoutId);
    const [row] = await tx
      .select({
        id: midtransPayoutEmails.id,
        payoutId: midtransPayoutEmails.payoutId,
        status: midtransPayoutEmails.status,
        reviewReason: midtransPayoutEmails.reviewReason,
        parseProblems: midtransPayoutEmails.parseProblems,
        grossSen: midtransPayoutEmails.grossSen,
        dkimExpired: midtransPayoutEmails.dkimExpired,
        rawMime: midtransPayoutEmails.rawMime,
      })
      .from(midtransPayoutEmails)
      .where(eq(midtransPayoutEmails.id, emailId))
      .for("update");
    if (!row) throw new MidtransPayoutReparseError("not_found");
    if (row.payoutId !== payoutId) throw new MidtransPayoutReparseError("changed");
    if (!REPARSABLE.has(row.status)) throw new MidtransPayoutReparseError("not_reparsable");
    if (!row.rawMime) throw new MidtransPayoutReparseError("raw_purged");

    const parsed = await parseStoredMidtransPayoutEmail(Buffer.from(row.rawMime));
    const parsedPayoutId = parsed.ok ? parsed.fields.payoutId : parsed.payoutId;
    if (parsedPayoutId !== payoutId) throw new MidtransPayoutReparseError("payout_id_changed");
    if (!parsed.ok && row.grossSen !== null) throw new MidtransPayoutReparseError("would_lose_parse");

    let covered = false;
    if (payoutId !== null) {
      const [rejection] = await tx.select({ payoutId: midtransPayoutRejections.payoutId }).from(midtransPayoutRejections).where(eq(midtransPayoutRejections.payoutId, payoutId));
      if (rejection) throw new MidtransPayoutReparseError("owner_rejected");
      covered = (await tx.select({ payoutId: midtransPayoutCoverage.payoutId }).from(midtransPayoutCoverage).where(eq(midtransPayoutCoverage.payoutId, payoutId))).length > 0;
    }

    // The same choice as ingest; a `manual` row stays manual (it only gets there through coverage).
    const status: MidtransPayoutEmailStatus =
      row.status === "manual" || covered ? "manual" : parsed.ok && !row.dkimExpired ? "pending" : "needs_review";
    const reviewReason: MidtransPayoutReviewReason | null = !parsed.ok ? "parse_failed" : status === "needs_review" ? "dkim_expired" : null;
    const parseProblems = parsed.ok ? null : parsed.problems;

    const updated = await tx
      .update(midtransPayoutEmails)
      .set({ ...(parsed.ok ? fieldColumns(parsed.fields) : UNPARSED), status, reviewReason, parseProblems })
      .where(and(eq(midtransPayoutEmails.id, row.id), eq(midtransPayoutEmails.status, row.status)))
      .returning({ id: midtransPayoutEmails.id });
    if (updated.length !== 1) throw new MidtransPayoutReparseError("changed");

    const outcome: MidtransPayoutReparseOutcome = {
      emailId: row.id,
      payoutId,
      parsed: parsed.ok,
      before: { status: row.status, reviewReason: row.reviewReason, parseProblems: row.parseProblems },
      after: { status, reviewReason, parseProblems },
    };
    await options.onReparsed?.(tx, outcome);
    return outcome;
  });
}
