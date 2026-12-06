import "server-only";
import { sql } from "drizzle-orm";
import { MIDTRANS_PAYOUT_SOURCE_TYPE, PAYMENT_SOURCE_TYPE, monthEndOf } from "@ammari/accounting";
import type { IngestMidtransPayoutResult } from "@ammari/accounting/midtrans-payout/ingest";
import { getBooksStart, midtransPayoutSource, runPostingExclusive, type Database as LedgerDatabase, type ExclusivePostingRun } from "@ammari/accounting/runner";
import type { Database } from "@/lib/db";
import { formatBalance } from "./format";

// Rule W12 in the admin app (docs/plans/midtrans-payout-email.md §3.3 step 7, §9.5):
//   - runMidtransPayoutPosting: the posting run right after an ingest committed, scoped to the W12 source. The same
//     runPostingExclusive entry the cron and "Posting sekarang" use (one run at a time; busy → skipped, the 15-minute
//     cron picks the row up). Recorded in posting_runs with trigger `cron` (an automatic run; the trigger CHECK has no
//     other automatic value, and `manual` requires a staff user). Never throws: ingest never fails because of posting.
//     Idempotent like every run: a second run finds the identical active journal and changes nothing.
//   - midtransPayoutCloseWarnings: the close warnings (warn, never block).

export type MidtransPayoutPostingOutcome =
  | { ran: true; inserted: number; reversed: number; issues: number; failed: number }
  | { ran: false; reason: "busy" | "error"; error?: string };

export async function runMidtransPayoutPosting(db: LedgerDatabase): Promise<MidtransPayoutPostingOutcome> {
  let run: ExclusivePostingRun;
  try {
    run = await runPostingExclusive(db, { trigger: "cron", sources: [midtransPayoutSource()] });
  } catch (error) {
    // Name only: a driver message can quote row values. The run row is already marked failed.
    const name = error instanceof Error ? error.name : typeof error;
    console.error(JSON.stringify({ event: "midtrans_payout_posting", outcome: "error", error: name }));
    return { ran: false, reason: "error", error: name };
  }
  if (!run.ran) {
    console.info(JSON.stringify({ event: "midtrans_payout_posting", outcome: "busy" }));
    return { ran: false, reason: "busy" };
  }
  const { result } = run;
  const outcome = { ran: true as const, inserted: result.insertedCount, reversed: result.reversedCount, issues: result.issueCount, failed: result.failedCount };
  console.info(JSON.stringify({ event: "midtrans_payout_posting", outcome: "done", runId: result.runId, ...outcome }));
  return outcome;
}

/** Whether a stored email calls for a posting run right away: a `pending` row, or a conflicting copy (which holds
 * its live row). Shared by the Worker endpoint and "Unggah email (.eml)". */
export function ingestNeedsPosting(result: IngestMidtransPayoutResult): boolean {
  return result.status === "pending" || (result.status === "duplicate" && result.reason === "payout_conflict");
}

/** How many days before month end a W1 payment is still "too recent to have been paid out" (§9.5). */
export const PAYOUT_AGING_DAYS = 7;

export interface MidtransReceivableAging {
  /** Open 1-1301 at month end (active journals in the books through the month's last day). */
  balance: number;
  /** W1 debits on 1-1301 dated in the month's last PAYOUT_AGING_DAYS days. */
  recentPaid: number;
}

/** §9.5 "Payout Midtrans belum masuk": 1-1301 at month end against the W1 debits of its last 7 days. */
export async function midtransReceivableAging(db: Database, month: string): Promise<MidtransReceivableAging> {
  const booksStart = await getBooksStart(db as unknown as LedgerDatabase);
  const monthEnd = monthEndOf(month);
  const [row] = (await db.execute(sql`
    select
      coalesce(sum(l.debit - l.credit), 0)::bigint as balance,
      coalesce(sum(l.debit) filter (
        where j.source_type = ${PAYMENT_SOURCE_TYPE} and j.source_event = 'paid'
          and j.entry_date > ${monthEnd}::date - ${PAYOUT_AGING_DAYS}::int
      ), 0)::bigint as recent_paid
    from journal_lines l
    join journal_entries j on j.id = l.entry_id
    join accounts a on a.code = l.account_code
    where a.system_key = 'receivable.midtrans'
      and j.reversed_by_entry_id is null and j.kind <> 'reversal'
      and j.entry_date between ${booksStart}::date and ${monthEnd}::date
  `)) as unknown as { balance: string; recent_paid: string }[];
  return { balance: Number(row?.balance ?? 0), recentPaid: Number(row?.recent_paid ?? 0) };
}

export function payoutNotReceivedWarning(aging: MidtransReceivableAging): string | null {
  const unpaid = aging.balance - aging.recentPaid;
  if (unpaid <= 0) return null;
  return `Payout Midtrans belum masuk: Piutang Midtrans di akhir bulan ${formatBalance(aging.balance)}, sedangkan pembayaran web ${PAYOUT_AGING_DAYS} hari terakhir bulan ini hanya ${formatBalance(aging.recentPaid)}. Sebesar ${formatBalance(unpaid)} sudah dibayar lebih dari seminggu tetapi belum tercatat cair. Periksa Akuntansi › Payout Midtrans (email terakhir diterima, payout yang ditahan) dan Rekonsiliasi.`;
}

/** Open W12 posting issues dated in `month` (§9.5 "Ada payout Midtrans perlu dicek"). They already count in the
 * close's open-issue override; this names them. */
export async function openMidtransPayoutIssueCount(db: Database, month: string): Promise<number> {
  const [row] = (await db.execute(sql`
    select count(distinct i.source_id)::int as count
    from posting_issues i
    where i.source_type = ${MIDTRANS_PAYOUT_SOURCE_TYPE} and i.resolved_at is null
      and i.source_date between ${month}::date and ${monthEndOf(month)}::date
  `)) as unknown as { count: number }[];
  return row?.count ?? 0;
}

export function payoutNeedsReviewWarning(count: number): string | null {
  if (count === 0) return null;
  return `Ada ${count} payout Midtrans perlu dicek di bulan ini (Akuntansi › Payout Midtrans). Payout itu belum dibukukan.`;
}

export async function midtransPayoutCloseWarnings(db: Database, month: string): Promise<string[]> {
  const [aging, held] = await Promise.all([midtransReceivableAging(db, month), openMidtransPayoutIssueCount(db, month)]);
  return [payoutNotReceivedWarning(aging), payoutNeedsReviewWarning(held)].filter((warning): warning is string => warning !== null);
}
