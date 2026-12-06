import "server-only";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  destinationMatches,
  midtransPayoutAccountIssue,
  midtransPayoutCheckFailures,
  MIDTRANS_PAYOUT_EVENT,
  MIDTRANS_PAYOUT_ISSUES,
  MIDTRANS_PAYOUT_SOURCE_TYPE,
  PAYMENT_SOURCE_TYPE,
  roundHalfUpToRupiahSen,
  type MidtransPayoutSnapshot,
} from "@ammari/accounting";
import { loadMidtransPayoutSnapshots, loadPostingContext } from "@ammari/accounting/runner";
import {
  accounts,
  auditLog,
  journalEntries,
  journalLines,
  midtransPayoutCoverage,
  midtransPayoutCoverageJournals,
  midtransPayoutEmails,
  midtransPayoutRejections,
  midtransPayoutSettings,
  orders,
  postingIssues,
  staffUsers,
  type MidtransPayoutEmailStatus,
} from "@ammari/db/schema";
import { resolvePagination, type Pagination } from "@ammari/ui/lib";
import { defaultDb, type Database } from "@/lib/db";
import { formatBalance } from "./format";
import { postingIssueMessage } from "./labels";
import { formatSen, rejectReasonLabel, parseProblemLabel, type PayoutTab, PAYOUT_TABS } from "./midtrans-payout-input";
import { midtransPayoutAccountCodes, midtransPayoutApprovalPlan, REMAINDER_ACCOUNT_TYPES, type MidtransPayoutApprovalPlan } from "./midtrans-payout-review";

// Reads of Akuntansi › Payout Midtrans (docs/plans/midtrans-payout-email.md §8). Read-only; callers check
// accounting.view. The raw email is never selected here (only whether it is still stored): it leaves the database
// through the download route alone, and no parsed account number beyond the last 4 digits exists at all.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUND_LOOKBACK_DAYS = 30;

export interface PayoutJournalLink {
  id: string;
  entryNo: string;
  /** Manual journals have their own page; a posting-runner journal is shown in Jurnal umum. */
  href: string;
  reversedByEntryNo: string | null;
}

export interface PayoutListRow {
  key: string;
  /** Null for a coverage row whose email never arrived ("email belum masuk"). */
  emailId: string | null;
  payoutId: string | null;
  date: Date;
  hasEmail: boolean;
  status: MidtransPayoutEmailStatus | null;
  grossSen: number | null;
  /** MDR + transaction fee + transfer fee, as the email states them. */
  feesSen: number | null;
  netSen: number | null;
  statusText: string;
  journals: PayoutJournalLink[];
}

export interface PayoutList {
  rows: PayoutListRow[];
  counts: Record<PayoutTab, number>;
  pagination: Pagination;
  lastReceivedAt: Date | null;
}

function journalListHref(entryDate: string): string {
  return `/accounting/journal?from=${entryDate}&to=${entryDate}&source=${MIDTRANS_PAYOUT_SOURCE_TYPE}&history=1`;
}

/** Every email row with its tab, plus coverage rows with no live email row (tab "manual"). */
const ENTRIES_SQL = sql`
  with entries as (
    select e.id::text as email_id, e.payout_id, coalesce(e.email_date, e.received_at) as at, e.status,
      e.reject_reason, e.review_reason, e.gross_sen, e.mdr_sen, e.transaction_fee_sen, e.transfer_fee_sen, e.net_sen,
      j.entry_no, j.entry_date::text as entry_date,
      case when e.status in ('rejected', 'duplicate') then 'rejected'
           when e.status = 'manual' then 'manual'
           when j.id is not null then 'booked'
           else 'review' end as tab
    from midtrans_payout_emails e
    left join journal_entries j on e.status not in ('rejected', 'duplicate')
      and j.source_type = ${MIDTRANS_PAYOUT_SOURCE_TYPE} and j.source_id = e.payout_id and j.source_event = ${MIDTRANS_PAYOUT_EVENT}
      and j.kind = 'system' and j.reversed_by_entry_id is null
    union all
    select null, c.payout_id, c.marked_at, null, null, null, null, null, null, null, null, null, null, 'manual'
    from midtrans_payout_coverage c
    where not exists (select 1 from midtrans_payout_emails e where e.payout_id = c.payout_id and e.status not in ('rejected', 'duplicate'))
  )`;

interface EntryRow {
  email_id: string | null;
  payout_id: string | null;
  at: Date | string;
  status: MidtransPayoutEmailStatus | null;
  reject_reason: string | null;
  review_reason: string | null;
  gross_sen: string | null;
  mdr_sen: string | null;
  transaction_fee_sen: string | null;
  transfer_fee_sen: string | null;
  net_sen: string | null;
  entry_no: string | null;
  entry_date: string | null;
  tab: PayoutTab;
}

const asNumber = (value: string | null) => (value === null ? null : Number(value));
const asDate = (value: Date | string) => (value instanceof Date ? value : new Date(value));

async function coverageJournals(db: Database, payoutIds: string[]): Promise<Map<string, PayoutJournalLink[]>> {
  const map = new Map<string, PayoutJournalLink[]>();
  if (payoutIds.length === 0) return map;
  const reversedBy = alias(journalEntries, "reversed_by");
  const rows = await db
    .select({ payoutId: midtransPayoutCoverageJournals.payoutId, id: journalEntries.id, entryNo: journalEntries.entryNo, reversedByEntryNo: reversedBy.entryNo })
    .from(midtransPayoutCoverageJournals)
    .innerJoin(journalEntries, eq(journalEntries.id, midtransPayoutCoverageJournals.journalEntryId))
    .leftJoin(reversedBy, eq(reversedBy.id, journalEntries.reversedByEntryId))
    .where(inArray(midtransPayoutCoverageJournals.payoutId, payoutIds))
    .orderBy(asc(journalEntries.entryNo));
  for (const { payoutId, ...journal } of rows) {
    map.set(payoutId, [...(map.get(payoutId) ?? []), { ...journal, href: `/accounting/journal/${journal.id}` }]);
  }
  return map;
}

async function openIssues(db: Database, payoutIds: string[]) {
  if (payoutIds.length === 0) return [];
  return db
    .select({ payoutId: postingIssues.sourceId, issueCode: postingIssues.issueCode, details: postingIssues.details })
    .from(postingIssues)
    .where(and(eq(postingIssues.sourceType, MIDTRANS_PAYOUT_SOURCE_TYPE), inArray(postingIssues.sourceId, payoutIds), isNull(postingIssues.resolvedAt)))
    .orderBy(desc(postingIssues.lastSeenAt));
}

function listStatusText(row: EntryRow, issue: string | null): string {
  if (row.email_id === null) return "Dicatat manual, email belum masuk";
  switch (row.status) {
    case "rejected":
    case "duplicate":
      return rejectReasonLabel(row.reject_reason);
    case "manual":
      return "Sudah dicatat manual";
    case "needs_review":
      return row.review_reason === "dkim_expired" ? "Tanda tangan email kedaluwarsa, perlu dicek" : "Isi email tidak bisa dibaca";
    case "voided":
      return row.entry_no ? "Dibatalkan, menunggu jurnal pembalik" : "Pembukuan dibatalkan";
    default:
      if (issue) return issue;
      if (row.entry_no) return "Dibukukan";
      return row.status === "approved" ? "Disetujui, menunggu posting" : "Menunggu posting";
  }
}

export async function listMidtransPayouts(tab: PayoutTab, rawPage: string | undefined, rawPerPage: string | undefined, db: Database = defaultDb): Promise<PayoutList> {
  const countRows = (await db.execute(sql`${ENTRIES_SQL} select tab, count(*)::int as count from entries group by tab`)) as unknown as { tab: PayoutTab; count: number }[];
  const counts = Object.fromEntries(PAYOUT_TABS.map((key) => [key, countRows.find((row) => row.tab === key)?.count ?? 0])) as Record<PayoutTab, number>;
  const pagination = resolvePagination({ rawPage, rawPerPage, totalCount: counts[tab] });
  const rows = (await db.execute(sql`${ENTRIES_SQL}
    select * from entries where tab = ${tab} order by at desc, payout_id desc, email_id desc
    limit ${pagination.limit} offset ${pagination.offset}`)) as unknown as EntryRow[];
  const payoutIds = [...new Set(rows.map((row) => row.payout_id).filter((id): id is string => id !== null))];
  const [issues, covered] = await Promise.all([openIssues(db, payoutIds), coverageJournals(db, payoutIds)]);
  // A spoofed email never counts: this line is how the owner notices that forwarding stopped.
  const [last] = await db
    .select({ at: sql<string | null>`max(${midtransPayoutEmails.receivedAt})` })
    .from(midtransPayoutEmails)
    .where(ne(midtransPayoutEmails.status, "rejected"));

  return {
    counts,
    pagination,
    lastReceivedAt: last?.at ? new Date(last.at) : null,
    rows: rows.map((row) => {
      const live = row.status !== null && row.status !== "rejected" && row.status !== "duplicate";
      const issue = live && row.status !== "manual" ? issues.find((candidate) => candidate.payoutId === row.payout_id) : undefined;
      const fees = row.mdr_sen === null ? null : Number(row.mdr_sen) + Number(row.transaction_fee_sen) + Number(row.transfer_fee_sen);
      const journals: PayoutJournalLink[] =
        row.entry_no && row.entry_date
          ? [{ id: row.entry_no, entryNo: row.entry_no, href: journalListHref(row.entry_date), reversedByEntryNo: null }]
          : tab === "manual" && row.payout_id
            ? (covered.get(row.payout_id) ?? [])
            : [];
      return {
        key: row.email_id ?? `coverage:${row.payout_id}`,
        emailId: row.email_id,
        payoutId: row.payout_id,
        date: asDate(row.at),
        hasEmail: row.email_id !== null,
        status: row.status,
        grossSen: asNumber(row.gross_sen),
        feesSen: fees,
        netSen: asNumber(row.net_sen),
        statusText: listStatusText(row, issue ? postingIssueMessage(issue.issueCode, issue.details) : null),
        journals,
      };
    }),
  };
}

// ---------- Detail ----------

export type PayoutCheckState = "pass" | "fail" | "waived" | "skipped";

export interface PayoutCheck {
  id: "c1" | "c2" | "c3" | "c4" | "c5" | "c6" | "c7" | "c8";
  label: string;
  state: PayoutCheckState;
  reason: string | null;
}

const CHECK_LABELS: Record<PayoutCheck["id"], string> = {
  c1: "Bersih sama dengan bruto dikurangi semua potongan",
  c2: "Bruto, bersih dan refund dalam rupiah bulat",
  c3: "Baris biaya cocok dengan potongan di email",
  c4: "Rekening tujuan sama dengan pengaturan",
  c5: "Belum dicatat manual dan tidak ganda",
  c6: "Bruto tidak melebihi Piutang Midtrans yang terbuka",
  c7: "Tidak ada refund di dalam payout",
  c8: "Akun tujuan jurnal tersedia",
};

/** c1–c8 as the owner reads them: failing now, waived by an approval, passed, or not checked. */
export function payoutChecks(snapshot: MidtransPayoutSnapshot, context: Parameters<typeof midtransPayoutAccountIssue>[0]): PayoutCheck[] {
  const { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen } = snapshot;
  if (grossSen === null || mdrSen === null || transactionFeeSen === null || refundSen === null || transferFeeSen === null || netSen === null) return [];
  const amounts = { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen };
  const actual = midtransPayoutCheckFailures(snapshot, amounts);
  // What is true of the email itself, approval aside, so a waived check is shown as waived and not as passed.
  const facts = midtransPayoutCheckFailures({ ...snapshot, status: "pending", remainderAccountCode: null, remainderAmount: null }, amounts);
  const accountIssue = midtransPayoutAccountIssue(context);
  const reasonOf = (code: string, details: Record<string, unknown> = {}) => postingIssueMessage(code, { payoutId: snapshot.payoutId, ...details });

  return (Object.keys(CHECK_LABELS) as PayoutCheck["id"][]).map((id): PayoutCheck => {
    const check = (state: PayoutCheckState, reason: string | null = null) => ({ id, label: CHECK_LABELS[id], state, reason });
    if (id === "c8") return accountIssue ? check("fail", reasonOf(accountIssue.issueCode, accountIssue.details)) : check("pass");
    // Not re-checked once booked (rules/midtrans-payout.ts decision 3): a later change of the settings never flags it.
    if (id === "c4" && snapshot.hasActiveJournal) return check("skipped", "Sudah dibukukan, tidak diperiksa lagi.");
    if (id === "c4" && snapshot.covered) return check("skipped", "Sudah dicatat manual, tidak diperiksa.");
    if (id === "c6") {
      if (snapshot.hasActiveJournal) return check("skipped", "Sudah dibukukan, tidak diperiksa lagi.");
      if (grossSen % 100 !== 0 || refundSen % 100 !== 0) return check("skipped", "Tidak bisa diperiksa: jumlahnya memuat sen.");
    }
    const failure = actual.find((candidate) => candidate.check === id);
    if (failure) return check("fail", reasonOf(failure.code, failure.details));
    const fact = facts.find((candidate) => candidate.check === id);
    if (fact) {
      const remainder = fact.code === MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen && snapshot.remainderAmount ? ` Selisih ${formatBalance(snapshot.remainderAmount)} dibukukan ke akun ${snapshot.remainderAccountCode}.` : "";
      return check("waived", `Disetujui lewat Bukukan setelah dicek.${remainder}`);
    }
    return check("pass");
  });
}

export interface PayoutRefundRecord {
  entryNo: string;
  entryDate: string;
  orderNo: string | null;
  accountCode: string;
  accountName: string;
  amount: number;
}

/** The refunds of web orders booked (W4) in the 30 days up to the email's date, with the account each one
 * credited (§6.4): the D-9 check before a payout holding a refund is approved. */
async function refundRecords(db: Database, emailDay: string): Promise<PayoutRefundRecord[]> {
  return db
    .select({
      entryNo: journalEntries.entryNo,
      entryDate: journalEntries.entryDate,
      orderNo: orders.orderNo,
      accountCode: journalLines.accountCode,
      accountName: sql<string>`${accounts.name}::text`,
      amount: journalLines.credit,
    })
    .from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(accounts, eq(accounts.code, journalLines.accountCode))
    .leftJoin(orders, eq(orders.id, journalLines.orderId))
    .where(
      and(
        eq(journalEntries.sourceType, PAYMENT_SOURCE_TYPE),
        inArray(journalEntries.sourceEvent, ["refunded", "gateway_refunded"]),
        eq(journalEntries.kind, "system"),
        isNull(journalEntries.reversedByEntryId),
        sql`${journalEntries.entryDate} between ${emailDay}::date - ${REFUND_LOOKBACK_DAYS}::int and ${emailDay}::date`,
        sql`${journalLines.credit} > 0`,
      ),
    )
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.entryNo));
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  upload_email: "Email diunggah",
  approve: "Disetujui lewat Bukukan setelah dicek",
  void: "Pembukuan dibatalkan",
  reject: "Ditolak (ID payout)",
  unreject: "Tolakan dibatalkan",
  mark_manual: "Ditandai sudah dicatat manual",
  move_coverage_link: "Kaitan jurnal dipindah karena jurnalnya diubah",
  download_email: "Email asli diunduh",
  reparse_email: "Email dibaca ulang",
};

export interface PayoutHistoryRow {
  id: string;
  at: Date;
  who: string;
  what: string;
  note: string | null;
}

async function payoutHistory(db: Database, entityIds: string[]): Promise<PayoutHistoryRow[]> {
  const rows = await db
    .select({ id: auditLog.id, at: auditLog.createdAt, who: staffUsers.name, action: auditLog.action, after: auditLog.after })
    .from(auditLog)
    .leftJoin(staffUsers, eq(staffUsers.id, auditLog.actorStaffUserId))
    .where(and(eq(auditLog.entityType, "midtrans_payout"), inArray(auditLog.entityId, entityIds)))
    .orderBy(desc(auditLog.createdAt))
    .limit(100);
  return rows.map((row) => {
    const after = (typeof row.after === "object" && row.after !== null ? row.after : {}) as Record<string, unknown>;
    const note = [after.reviewNote, after.voidReason, after.reason, after.note].find((value): value is string => typeof value === "string" && value !== "");
    const moved = typeof after.fromEntryNo === "string" && typeof after.toEntryNo === "string" ? `${after.fromEntryNo} ke ${after.toEntryNo}` : null;
    return { id: String(row.id), at: row.at, who: row.who ?? "Sistem", what: AUDIT_ACTION_LABELS[row.action] ?? row.action, note: note ?? moved };
  });
}

export interface PayoutDetail {
  id: string;
  payoutId: string | null;
  status: MidtransPayoutEmailStatus;
  statusLabel: string;
  receivedAt: Date;
  emailDate: Date | null;
  ingestRoute: "email_worker" | "upload";
  dkimExpired: boolean;
  rejectReason: string | null;
  parseProblems: string[];
  amounts: { label: string; value: string }[];
  recomputedNet: string | null;
  /** `branch` is null when the email's Branch Name was empty (the real layout). Never more than the last 4 digits. */
  destination: { bankName: string; accountName: string; branch: string | null; last4: string; matches: boolean | null } | null;
  settings: { bankName: string; accountName: string; last4: string } | null;
  openReceivable: number | null;
  checks: PayoutCheck[];
  issues: string[];
  journals: { id: string; entryNo: string; entryDate: string; kind: string; reversed: boolean; href: string }[];
  coverage: { note: string; markedBy: string | null; markedAt: Date; journals: PayoutJournalLink[] } | null;
  refunds: PayoutRefundRecord[] | null;
  review: { reviewedAt: Date; note: string; remainderAccountCode: string | null; remainderAmount: number | null } | null;
  voided: { at: Date; reason: string } | null;
  siblings: { id: string; statusLabel: string; reason: string | null; receivedAt: Date }[];
  raw: "stored" | "purged" | "never_stored";
  history: PayoutHistoryRow[];
  hasActiveJournal: boolean;
  actions: {
    approval: MidtransPayoutApprovalPlan;
    canVoid: boolean;
    canReject: boolean;
    canMarkManual: boolean;
    /** "Batalkan tolakan": a copy the owner rejected, while its payout id is still rejected. */
    canUnreject: boolean;
    /** "Baca ulang email": a needs_review or manual row whose raw email is still stored. */
    canReparse: boolean;
  };
  /** The owner's rejection of this payout id ("Tolak"), while it stands. */
  rejection: { reason: string; at: Date } | null;
}

export const PAYOUT_STATUS_LABELS: Record<MidtransPayoutEmailStatus, string> = {
  rejected: "Ditolak",
  needs_review: "Perlu dicek",
  pending: "Menunggu posting",
  approved: "Disetujui",
  manual: "Sudah dicatat manual",
  voided: "Pembukuan dibatalkan",
  duplicate: "Duplikat atau ditolak",
};

export async function getMidtransPayoutDetail(id: string, db: Database = defaultDb): Promise<PayoutDetail | null> {
  if (!UUID.test(id)) return null;
  const [row] = await db
    .select({
      id: midtransPayoutEmails.id,
      payoutId: midtransPayoutEmails.payoutId,
      status: midtransPayoutEmails.status,
      receivedAt: midtransPayoutEmails.receivedAt,
      emailDate: midtransPayoutEmails.emailDate,
      ingestRoute: midtransPayoutEmails.ingestRoute,
      dkimExpired: midtransPayoutEmails.dkimExpired,
      rejectReason: midtransPayoutEmails.rejectReason,
      reviewReason: midtransPayoutEmails.reviewReason,
      parseProblems: midtransPayoutEmails.parseProblems,
      grossSen: midtransPayoutEmails.grossSen,
      mdrSen: midtransPayoutEmails.mdrSen,
      transactionFeeSen: midtransPayoutEmails.transactionFeeSen,
      refundSen: midtransPayoutEmails.refundSen,
      transferFeeSen: midtransPayoutEmails.transferFeeSen,
      netSen: midtransPayoutEmails.netSen,
      destBankName: midtransPayoutEmails.destBankName,
      destAccountName: midtransPayoutEmails.destAccountName,
      destBranch: midtransPayoutEmails.destBranch,
      destAccountLast4: midtransPayoutEmails.destAccountLast4,
      reviewedAt: midtransPayoutEmails.reviewedAt,
      reviewNote: midtransPayoutEmails.reviewNote,
      remainderAccountCode: midtransPayoutEmails.remainderAccountCode,
      remainderAmount: midtransPayoutEmails.remainderAmount,
      voidedAt: midtransPayoutEmails.voidedAt,
      voidReason: midtransPayoutEmails.voidReason,
      hasRaw: sql<boolean>`${midtransPayoutEmails.rawMime} is not null`,
      rawPurgedAt: midtransPayoutEmails.rawPurgedAt,
    })
    .from(midtransPayoutEmails)
    .where(eq(midtransPayoutEmails.id, id));
  if (!row) return null;

  const payoutId = row.payoutId;
  const live = row.status !== "rejected" && row.status !== "duplicate";
  const [setting] = await db
    .select({ bankName: midtransPayoutSettings.bankName, accountName: midtransPayoutSettings.accountName, last4: midtransPayoutSettings.accountLast4 })
    .from(midtransPayoutSettings);
  const context = await loadPostingContext(db);
  const snapshot = live && payoutId ? ((await loadMidtransPayoutSnapshots(db, { payoutId })).find((candidate) => candidate.id === row.id) ?? null) : null;

  const journals =
    live && payoutId
      ? await db
          .select({ id: journalEntries.id, entryNo: journalEntries.entryNo, entryDate: journalEntries.entryDate, kind: journalEntries.kind, reversedById: journalEntries.reversedByEntryId })
          .from(journalEntries)
          .where(and(eq(journalEntries.sourceType, MIDTRANS_PAYOUT_SOURCE_TYPE), eq(journalEntries.sourceId, payoutId)))
          .orderBy(asc(journalEntries.createdAt), asc(journalEntries.entryNo))
      : [];

  let coverage: PayoutDetail["coverage"] = null;
  if (payoutId) {
    const [covered] = await db
      .select({ note: midtransPayoutCoverage.note, markedAt: midtransPayoutCoverage.markedAt, markedBy: staffUsers.name })
      .from(midtransPayoutCoverage)
      .leftJoin(staffUsers, eq(staffUsers.id, midtransPayoutCoverage.markedByStaffUserId))
      .where(eq(midtransPayoutCoverage.payoutId, payoutId));
    if (covered) coverage = { ...covered, journals: (await coverageJournals(db, [payoutId])).get(payoutId) ?? [] };
  }

  const [rejection] = payoutId
    ? await db
        .select({ reason: midtransPayoutRejections.reason, at: midtransPayoutRejections.rejectedAt })
        .from(midtransPayoutRejections)
        .where(eq(midtransPayoutRejections.payoutId, payoutId))
    : [];

  const siblings = payoutId
    ? await db
        .select({ id: midtransPayoutEmails.id, status: midtransPayoutEmails.status, reason: midtransPayoutEmails.rejectReason, receivedAt: midtransPayoutEmails.receivedAt })
        .from(midtransPayoutEmails)
        .where(and(eq(midtransPayoutEmails.payoutId, payoutId), ne(midtransPayoutEmails.id, row.id)))
        .orderBy(desc(midtransPayoutEmails.receivedAt))
    : [];

  const { grossSen, mdrSen, transactionFeeSen, refundSen, transferFeeSen, netSen } = row;
  const parsed = grossSen !== null && mdrSen !== null && transactionFeeSen !== null && refundSen !== null && transferFeeSen !== null && netSen !== null;
  const expectedNet = parsed ? grossSen - mdrSen - transactionFeeSen - refundSen - transferFeeSen : null;
  const amounts = parsed
    ? [
        { label: "Gross payout amount (bruto)", value: formatSen(grossSen) },
        { label: "MDR", value: formatSen(-mdrSen) },
        { label: "Transaction fee", value: formatSen(-transactionFeeSen) },
        { label: "Refund", value: formatSen(-refundSen) },
        { label: "Transfer fee", value: formatSen(-transferFeeSen) },
        { label: "Net (Rounded) Payout Amount (bersih)", value: formatSen(netSen) },
      ]
    : [];

  const destination =
    row.destBankName !== null && row.destAccountName !== null && row.destAccountLast4 !== null
      ? {
          bankName: row.destBankName,
          accountName: row.destAccountName,
          branch: row.destBranch,
          last4: row.destAccountLast4,
          matches: setting ? destinationMatches(row, { bankName: setting.bankName, accountName: setting.accountName, accountLast4: setting.last4 }) : null,
        }
      : null;

  const hasActiveJournal = snapshot?.hasActiveJournal ?? false;
  const issues = live && payoutId && row.status !== "manual" ? await openIssues(db, [payoutId]) : [];
  const emailDay = row.emailDate ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(row.emailDate) : null;
  const history = await payoutHistory(db, payoutId ? [payoutId, row.id] : [row.id]);

  return {
    id: row.id,
    payoutId,
    status: row.status,
    statusLabel: hasActiveJournal && row.status !== "voided" ? "Dibukukan" : PAYOUT_STATUS_LABELS[row.status],
    receivedAt: row.receivedAt,
    emailDate: row.emailDate,
    ingestRoute: row.ingestRoute,
    dkimExpired: row.dkimExpired,
    rejectReason: row.rejectReason ? rejectReasonLabel(row.rejectReason) : null,
    parseProblems: (row.parseProblems ?? []).map(parseProblemLabel),
    amounts,
    recomputedNet: expectedNet === null || expectedNet < 0 ? (expectedNet === null ? null : formatSen(expectedNet)) : `${formatSen(expectedNet)}, dibulatkan ${formatSen(roundHalfUpToRupiahSen(expectedNet))}`,
    destination,
    settings: setting ?? null,
    openReceivable: snapshot && parsed ? snapshot.openReceivable : null,
    checks: snapshot ? payoutChecks(snapshot, context) : [],
    issues: issues.map((issue) => postingIssueMessage(issue.issueCode, issue.details)),
    journals: journals.map((journal) => ({
      id: journal.id,
      entryNo: journal.entryNo,
      entryDate: journal.entryDate,
      kind: journal.kind,
      reversed: journal.reversedById !== null,
      href: journalListHref(journal.entryDate),
    })),
    coverage,
    refunds: snapshot && refundSen !== null && refundSen > 0 && emailDay ? await refundRecords(db, emailDay) : null,
    review: row.reviewedAt && row.reviewNote ? { reviewedAt: row.reviewedAt, note: row.reviewNote, remainderAccountCode: row.remainderAccountCode, remainderAmount: row.remainderAmount } : null,
    voided: row.voidedAt && row.voidReason ? { at: row.voidedAt, reason: row.voidReason } : null,
    siblings: siblings.map((sibling) => ({ id: sibling.id, statusLabel: PAYOUT_STATUS_LABELS[sibling.status], reason: sibling.reason ? rejectReasonLabel(sibling.reason) : null, receivedAt: sibling.receivedAt })),
    raw: row.hasRaw ? "stored" : row.rawPurgedAt && row.rawPurgedAt.getTime() - row.receivedAt.getTime() < 60_000 ? "never_stored" : "purged",
    history,
    hasActiveJournal,
    actions: {
      approval: midtransPayoutApprovalPlan(row, snapshot, context),
      canVoid: row.status === "approved" || (row.status === "pending" && hasActiveJournal),
      canReject: !hasActiveJournal && (row.status === "pending" || row.status === "needs_review"),
      canMarkManual: payoutId !== null && !hasActiveJournal && (row.status === "needs_review" || row.status === "pending" || row.status === "approved" || row.status === "voided"),
      canUnreject: payoutId !== null && row.status === "duplicate" && row.rejectReason === "owner_rejected" && rejection !== undefined,
      canReparse: row.hasRaw && (row.status === "needs_review" || row.status === "manual") && rejection === undefined,
    },
    rejection: rejection ?? null,
  };
}

// ---------- Choices ----------

export async function listRemainderAccounts(db: Database = defaultDb): Promise<{ code: string; name: string }[]> {
  return db
    .select({ code: accounts.code, name: sql<string>`${accounts.name}::text` })
    .from(accounts)
    .where(and(eq(accounts.isActive, true), eq(accounts.isHeader, false), inArray(accounts.type, [...REMAINDER_ACCOUNT_TYPES])))
    .orderBy(asc(accounts.sortOrder), asc(accounts.code));
}

export interface CoverageJournalChoice {
  entryNo: string;
  entryDate: string;
  description: string;
  amount: number;
}

/** Active manual journals touching 1-1301 or the payout bank account, newest first: the usual picks of "Tandai
 * sudah dicatat manual". Any other manual journal can still be typed by number. */
export async function listCoverageJournalChoices(db: Database = defaultDb): Promise<CoverageJournalChoice[]> {
  const codes = await midtransPayoutAccountCodes(db);
  if (codes.length === 0) return [];
  return db
    .select({
      entryNo: journalEntries.entryNo,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      // The whole journal's amount (one side), whichever of its lines made it a choice.
      amount: sql<number>`(select coalesce(sum(t.debit), 0) from journal_lines t where t.entry_id = "journal_entries"."id")::bigint`.mapWith(Number),
    })
    .from(journalEntries)
    .innerJoin(journalLines, and(eq(journalLines.entryId, journalEntries.id), inArray(journalLines.accountCode, codes)))
    .where(
      and(
        eq(journalEntries.kind, "manual"),
        isNull(journalEntries.reversedByEntryId),
        sql`not exists (select 1 from midtrans_payout_coverage_journals c where c.journal_entry_id = "journal_entries"."id")`,
      ),
    )
    .groupBy(journalEntries.id)
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.entryNo))
    .limit(20);
}

/** The payouts a manual journal is recorded as covering ("Tandai menutup payout Midtrans"). */
export async function listPayoutsCoveredByJournal(entryId: string, db: Database = defaultDb): Promise<{ payoutId: string; emailId: string | null }[]> {
  if (!UUID.test(entryId)) return [];
  return db
    .select({
      payoutId: midtransPayoutCoverageJournals.payoutId,
      emailId: sql<string | null>`(select e.id::text from midtrans_payout_emails e where e.payout_id = ${midtransPayoutCoverageJournals}.payout_id and e.status = 'manual' limit 1)`,
    })
    .from(midtransPayoutCoverageJournals)
    .where(eq(midtransPayoutCoverageJournals.journalEntryId, entryId))
    .orderBy(asc(midtransPayoutCoverageJournals.payoutId));
}

export async function getMidtransPayoutSettings(db: Database = defaultDb) {
  const [setting] = await db
    .select({ bankName: midtransPayoutSettings.bankName, accountName: midtransPayoutSettings.accountName, accountLast4: midtransPayoutSettings.accountLast4 })
    .from(midtransPayoutSettings);
  return setting ?? null;
}
