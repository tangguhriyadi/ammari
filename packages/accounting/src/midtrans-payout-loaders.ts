import "server-only";
import { sql } from "drizzle-orm";
import { MIDTRANS_PAYOUT_LIVE_STATUSES, MIDTRANS_PAYOUT_SOURCE_TYPE, midtransPayoutSettings, type MidtransPayoutEmailStatus } from "@ammari/db/schema";
import { getBooksStart } from "./books-start";
import type { Database, Tx } from "./ledger-write";
import { MIDTRANS_PAYOUT_EVENT, type MidtransPayoutDestinationSetting, type MidtransPayoutSnapshot } from "./rules/midtrans-payout";
import { PAID_LIKE_STATUSES, PAYMENT_SOURCE_TYPE } from "./rules/sales";

// Snapshot loader for rule W12 (docs/plans/midtrans-payout-email.md §6, §6.2). Read-only. Every live row for a
// payout id (needs_review, pending, approved, manual, voided): the rule's eligibility gate (eligibility.ts) decides
// what may post; loading manual/needs_review rows too lets a row that left `pending` resolve the issue it held.
// Rows without a payout id or an email date never reach the rule (a parse failure without an id, or `rejected`).
//
// The live context per row, in SQL:
//   - open 1-1301 (§6.2): Σ debit − credit on the account holding system key `receivable.midtrans`, over ACTIVE
//     journals (not reversed, not a reversal) in the main books (entry_date from the books start) dated on or before
//     the email's Jakarta date, this payout's own W12 journals excluded;
//   - coverage, the owner's rejection (0074), a `payout_conflict` duplicate, other live rows, an active W12 journal
//     for the key;
//   - paid web payments (W1's paid states, rules/sales.ts PAID_LIKE) from the books start through the email's
//     Jakarta date whose W1 journal (payment, id, paid) is not active: a remainder is never offered or posted while
//     any exists (rules/midtrans-payout.ts decision 4);
//   - the destination settings (one row or none).

/** The per-payout advisory lock shared with ingest, the admin actions and the 0071/0073 triggers (§7). */
export async function lockMidtransPayout(tx: Database, payoutId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`midtrans_payout:${payoutId}`}))`);
}

const LIVE_STATUSES_SQL = sql.join(
  MIDTRANS_PAYOUT_LIVE_STATUSES.map((status) => sql`${status}`),
  sql`, `,
);

interface Row {
  id: string;
  payout_id: string;
  status: MidtransPayoutEmailStatus;
  dkim_expired: boolean;
  reviewed_by_staff_user_id: string | null;
  email_date: Date | string;
  gross_sen: string | number | null;
  mdr_sen: string | number | null;
  transaction_fee_sen: string | number | null;
  refund_sen: string | number | null;
  transfer_fee_sen: string | number | null;
  net_sen: string | number | null;
  dest_bank_name: string | null;
  dest_account_name: string | null;
  dest_account_last4: string | null;
  remainder_account_code: string | null;
  remainder_amount: string | number | null;
  covered: boolean;
  conflict: boolean;
  other_live_rows: number;
  has_active_journal: boolean;
  owner_rejected: boolean;
  open_receivable: string | number;
  unposted_paid_count: number;
  unposted_paid_amount: string | number;
}

function num(value: string | number | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`midtrans payout loader: ${String(value)} is not a safe integer`);
  return n;
}

export async function loadMidtransPayoutSnapshots(db: Database, options: { payoutId?: string } = {}): Promise<MidtransPayoutSnapshot[]> {
  const booksStart = await getBooksStart(db);
  // Only rows that can post need c6's inputs, so a run reads them for pending / approved rows only. A read of one
  // payout (the admin review page, "Bukukan setelah dicek") needs them for any parsed row.
  const needsC6 = sql`(e.status in ('pending', 'approved') or (${options.payoutId !== undefined}::boolean and e.gross_sen is not null))`;
  const rows = (await db.execute(sql`
    select
      e.id, e.payout_id, e.status, e.dkim_expired, e.reviewed_by_staff_user_id, e.email_date,
      e.gross_sen, e.mdr_sen, e.transaction_fee_sen, e.refund_sen, e.transfer_fee_sen, e.net_sen,
      e.dest_bank_name, e.dest_account_name, e.dest_account_last4,
      e.remainder_account_code, e.remainder_amount,
      exists (select 1 from midtrans_payout_coverage c where c.payout_id = e.payout_id) as covered,
      exists (
        select 1 from midtrans_payout_emails d
        where d.payout_id = e.payout_id and d.status = 'duplicate' and d.reject_reason = 'payout_conflict'
      ) as conflict,
      (
        select count(*)::int from midtrans_payout_emails o
        where o.payout_id = e.payout_id and o.id <> e.id and o.status in (${LIVE_STATUSES_SQL})
      ) as other_live_rows,
      exists (
        select 1 from journal_entries j
        where j.source_type = ${MIDTRANS_PAYOUT_SOURCE_TYPE} and j.source_id = e.payout_id and j.source_event = ${MIDTRANS_PAYOUT_EVENT}
          and j.kind = 'system' and j.reversed_by_entry_id is null
      ) as has_active_journal,
      exists (select 1 from midtrans_payout_rejections r where r.payout_id = e.payout_id) as owner_rejected,
      coalesce(u.unposted_paid_count, 0) as unposted_paid_count,
      coalesce(u.unposted_paid_amount, 0) as unposted_paid_amount,
      case when ${needsC6} then (
        select coalesce(sum(l.debit - l.credit), 0)::bigint
        from journal_lines l
        join journal_entries j on j.id = l.entry_id
        join accounts a on a.code = l.account_code
        where a.system_key = 'receivable.midtrans'
          and j.reversed_by_entry_id is null and j.kind <> 'reversal'
          and j.entry_date >= ${booksStart}::date
          and j.entry_date <= (e.email_date at time zone 'Asia/Jakarta')::date
          and not (j.source_type is not distinct from ${MIDTRANS_PAYOUT_SOURCE_TYPE} and j.source_id is not distinct from e.payout_id)
      ) else 0 end as open_receivable
    from midtrans_payout_emails e
    left join lateral (
      select count(*)::int as unposted_paid_count, coalesce(sum(p.gross_amount), 0)::bigint as unposted_paid_amount
      from payments p
      where ${needsC6}
        -- Only read while the payout has no active W12 journal: the rule ignores it afterwards.
        and not exists (
          select 1 from journal_entries b
          where b.source_type = ${MIDTRANS_PAYOUT_SOURCE_TYPE} and b.source_id = e.payout_id and b.source_event = ${MIDTRANS_PAYOUT_EVENT}
            and b.kind = 'system' and b.reversed_by_entry_id is null
        )
        and p.paid_at is not null and p.status in (${sql.join(PAID_LIKE_STATUSES.map((status) => sql`${status}`), sql`, `)})
        and (p.paid_at at time zone 'Asia/Jakarta')::date between ${booksStart}::date and (e.email_date at time zone 'Asia/Jakarta')::date
        and not exists (
          select 1 from journal_entries w
          where w.source_type = ${PAYMENT_SOURCE_TYPE} and w.source_id = p.id::text and w.source_event = 'paid'
            and w.kind <> 'reversal' and w.reversed_by_entry_id is null
        )
    ) u on true
    where e.status in (${LIVE_STATUSES_SQL})
      and e.payout_id is not null and e.email_date is not null
      ${options.payoutId === undefined ? sql`` : sql`and e.payout_id = ${options.payoutId}`}
    order by e.email_date, e.id
  `)) as unknown as Row[];
  if (rows.length === 0) return [];

  const [setting] = await db
    .select({ bankName: midtransPayoutSettings.bankName, accountName: midtransPayoutSettings.accountName, accountLast4: midtransPayoutSettings.accountLast4 })
    .from(midtransPayoutSettings);
  const settings: MidtransPayoutDestinationSetting | null = setting ?? null;

  return rows.map((row) => ({
    id: row.id,
    payoutId: row.payout_id,
    status: row.status,
    dkimExpired: row.dkim_expired,
    reviewedByStaffUserId: row.reviewed_by_staff_user_id,
    emailDate: row.email_date instanceof Date ? row.email_date : new Date(row.email_date),
    grossSen: num(row.gross_sen),
    mdrSen: num(row.mdr_sen),
    transactionFeeSen: num(row.transaction_fee_sen),
    refundSen: num(row.refund_sen),
    transferFeeSen: num(row.transfer_fee_sen),
    netSen: num(row.net_sen),
    destBankName: row.dest_bank_name,
    destAccountName: row.dest_account_name,
    destAccountLast4: row.dest_account_last4,
    remainderAccountCode: row.remainder_account_code,
    remainderAmount: num(row.remainder_amount),
    covered: row.covered,
    conflict: row.conflict,
    otherLiveRows: row.other_live_rows,
    hasActiveJournal: row.has_active_journal,
    ownerRejected: row.owner_rejected,
    unpostedPaidCount: row.unposted_paid_count,
    unpostedPaidAmount: num(row.unposted_paid_amount) ?? 0,
    openReceivable: num(row.open_receivable) ?? 0,
    settings,
  }));
}

/** Whether payout `payoutId` has an active W12 journal. Call under lockMidtransPayout. */
export async function hasActiveMidtransPayoutJournal(tx: Tx | Database, payoutId: string): Promise<boolean> {
  const [row] = (await tx.execute(sql`
    select exists (
      select 1 from journal_entries j
      where j.source_type = ${MIDTRANS_PAYOUT_SOURCE_TYPE} and j.source_id = ${payoutId} and j.source_event = ${MIDTRANS_PAYOUT_EVENT}
        and j.kind = 'system' and j.reversed_by_entry_id is null
    ) as active
  `)) as unknown as { active: boolean }[];
  return row?.active === true;
}
