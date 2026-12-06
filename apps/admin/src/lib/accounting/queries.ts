import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  accounts,
  businessExpenses,
  channels,
  journalEntries,
  journalLines,
  postingIssues,
  postingRuns,
  staffUsers,
  supplierPayments,
  suppliers,
  type AccountNormalBalance,
  type ChannelId,
  type JournalEntryKind,
} from "@ammari/db/schema";
import { qualifiedColumn } from "@ammari/db/sql-helpers";
import { monthEndOf, resolveReportRange, type ReportRange } from "@ammari/accounting";
import { getBooksStart } from "@ammari/accounting/runner";
import { loadClosedMonths } from "@ammari/accounting/ledger-write";
import { resolvePagination, type Pagination } from "@ammari/ui/lib";
import { activeAttachmentCount } from "@/lib/attachments/queries";
import { defaultDb, type Database } from "@/lib/db";
import type { JournalFilters, LedgerFilters } from "./filters";
import { postingStatus, type PostingRunInfo, type PostingStatus } from "./posting-status";

// Reads for Jurnal umum and Buku besar (docs/plans/accounting.md §6, Session 2). Read-only: the
// journal tables are written by the posting runner (packages/accounting) and, since Session 4, by
// manual/opening journals and their reversals (manual-journals.ts, opening-balance.ts). Balances are
// summed from the books start (books.ts, accounting_books.books_start: 1 Oct 2026), whose opening
// balance is zero; the 1 Oct in-kind contribution is an ordinary October journal.

export interface SourceRef {
  label: string;
  href: string | null;
}

export interface JournalLineRow {
  lineNo: number;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  memo: string | null;
}

export interface JournalEntryRow {
  id: string;
  entryNo: string;
  entryDate: string;
  sourceDate: string | null;
  kind: JournalEntryKind;
  description: string;
  sourceType: string | null;
  sourceEvent: string | null;
  source: SourceRef | null;
  reversesEntryNo: string | null;
  reversedByEntryNo: string | null;
  /** D-29: the manual journal this one replaced through "Ubah" ("menggantikan JU-…"). */
  replacesEntryNo: string | null;
  /** D-29: the journal that replaced this one ("diganti oleh JU-…"), with its id for the link. */
  replacedByEntryNo: string | null;
  replacedById: string | null;
  /** This is the automatic reversal of an edited original (hidden with it by default). */
  isEditReversal: boolean;
  lines: JournalLineRow[];
  debitTotal: number;
  /** A manual or opening journal not yet reversed: staff may reverse it (plan §7). */
  canReverse: boolean;
  /** "Ubah" (D-29): an active manual journal whose month is open. The page also needs accounting.manage. */
  canEdit: boolean;
  /** "Ubah di sumber" (D-29): the page of the record an active automatic journal comes from, where an
   * edit reposts it. Null for a manual journal or a source without a page. */
  editSourceHref: string | null;
  /** Active attachments (record_attachments); only manual and opening journals have any. */
  attachmentCount: number;
  postedByName: string | null;
}

/** "Ubah di sumber" (D-29): the admin page of the record an automatic journal comes from, by its posting
 * key, as SQL (one expression, no extra round trip). Unknown and period-close sources give null. */
function sourceEditPath(): SQL<string | null> {
  const sourceType = qualifiedColumn(journalEntries, journalEntries.sourceType);
  const sourceId = qualifiedColumn(journalEntries, journalEntries.sourceId);
  // Compared as uuid (never id::text), so each lookup uses the source table's primary key; a source id
  // that is not a uuid finds nothing instead of failing the cast.
  const sourceUuid = sql`(case when ${sourceId} ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then ${sourceId}::uuid end)`;
  return sql<string | null>`case ${sourceType}
    when 'business_expense' then '/expenses/' || ${sourceId}
    when 'supplier_payment' then (select case when sp.purchase_id is not null then '/purchases/payments/' || sp.id when sp.production_batch_id is not null then '/production/payments/' || sp.id end from supplier_payments sp where sp.id = ${sourceUuid})
    when 'purchase' then '/purchases/' || ${sourceId}
    when 'production_batch' then '/production/' || ${sourceId}
    when 'goods_receipt_item' then (select coalesce('/purchases/' || gr.purchase_id, '/production/' || gr.production_batch_id) from goods_receipt_items gri join goods_receipts gr on gr.id = gri.goods_receipt_id where gri.id = ${sourceUuid})
    when 'defect_movement' then '/stock/defects'
    when 'fabric_stock_movement' then (select '/purchases/' || m.id from fabric_stock_movements m where m.id = ${sourceUuid} and m.type = 'purchase' and m.ref_type <> 'goods_receipt')
    when 'accessory_movement' then (select '/purchases/' || m.id from accessory_movements m where m.id = ${sourceUuid} and m.type = 'purchase' and m.ref_type <> 'goods_receipt')
    when 'stock_movement' then (select '/stock/' || m.sku from stock_movements m where m.id = ${sourceUuid})
    when 'order' then '/orders/' || ${sourceId}
    when 'payment' then (select '/orders/' || p.order_id from payments p where p.id = ${sourceUuid})
    when 'shipment' then (select '/orders/' || s.order_id from shipments s where s.id = ${sourceUuid})
    when 'order_channel_fee' then (select '/orders/' || f.order_id from order_channel_fees f where f.id = ${sourceUuid})
    when 'order_settlement' then (select '/orders/' || o.order_id from order_settlements o where o.id = ${sourceUuid})
    when 'midtrans_payout' then (select '/accounting/midtrans-payouts/' || e.id from midtrans_payout_emails e where e.payout_id = ${sourceId} and e.status not in ('rejected', 'duplicate'))
  end`;
}

/** The document a journal came from, with a link to its page when one exists. */
function sourceRef(row: {
  sourceType: string | null;
  expenseNo: string | null;
  paymentNo: string | null;
  purchaseId: string | null;
  productionBatchId: string | null;
}): SourceRef | null {
  if (row.sourceType === "business_expense" && row.expenseNo) return { label: row.expenseNo, href: null };
  if (row.sourceType === "supplier_payment" && row.paymentNo) {
    if (row.purchaseId) return { label: row.paymentNo, href: `/purchases/${row.purchaseId}` };
    if (row.productionBatchId) return { label: row.paymentNo, href: `/production/${row.productionBatchId}` };
    return { label: row.paymentNo, href: null };
  }
  return null;
}

/** D-29: hides the superseded pairs, an edited original (some journal replaces it) and its automatic
 * reversal. The list and its totals both use exactly this; reports never do (they count every journal). */
export function notSupersededCondition(): SQL {
  return sql`not exists (select 1 from ${journalEntries} as "superseding" where "superseding"."replaces_entry_id" = (case when ${qualifiedColumn(journalEntries, journalEntries.kind)} = 'reversal' then ${qualifiedColumn(journalEntries, journalEntries.reversesEntryId)} else ${qualifiedColumn(journalEntries, journalEntries.id)} end))`;
}

function journalWhere(filters: JournalFilters): SQL | undefined {
  const conditions: (SQL | undefined)[] = [gte(journalEntries.entryDate, filters.from), lte(journalEntries.entryDate, filters.to)];
  if (!filters.showHistory) conditions.push(notSupersededCondition());
  if (filters.sourceType) conditions.push(eq(journalEntries.sourceType, filters.sourceType));
  if (filters.kind) conditions.push(eq(journalEntries.kind, filters.kind));
  if (filters.accountCode) {
    conditions.push(
      // qualifiedColumn on both sides of the correlation: a bare ${journalEntries.id} renders
      // unqualified when the outer query has no join (packages/db/src/sql-helpers.ts).
      sql`exists (select 1 from ${journalLines} where ${qualifiedColumn(journalLines, journalLines.entryId)} = ${qualifiedColumn(journalEntries, journalEntries.id)} and ${qualifiedColumn(journalLines, journalLines.accountCode)} = ${filters.accountCode})`,
    );
  }
  return and(...conditions);
}

export async function listJournalEntries(
  filters: JournalFilters,
  rawPage: string | undefined,
  rawPerPage: string | undefined,
  db: Database = defaultDb,
): Promise<{ rows: JournalEntryRow[]; pagination: Pagination }> {
  const where = journalWhere(filters);
  const [countRow] = await db.select({ totalCount: sql<number>`count(*)::int` }).from(journalEntries).where(where);
  const pagination = resolvePagination({ rawPage, rawPerPage, totalCount: countRow?.totalCount ?? 0 });
  return { rows: await selectJournalRows(db, where, pagination), pagination };
}

export interface JournalTotals {
  debit: number;
  credit: number;
}

/** Debit and credit summed over every journal matching the list's filters, across all pages. With an
 * account filter only that account's lines count, so the two sides need not be equal. */
export async function getJournalTotals(filters: JournalFilters, db: Database = defaultDb): Promise<JournalTotals> {
  const [row] = await db
    .select({
      debit: sql<number>`coalesce(sum(${journalLines.debit}), 0)::bigint`.mapWith(Number),
      credit: sql<number>`coalesce(sum(${journalLines.credit}), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(journalWhere(filters), filters.accountCode ? eq(journalLines.accountCode, filters.accountCode) : undefined));
  return { debit: row?.debit ?? 0, credit: row?.credit ?? 0 };
}

/** One manual or opening journal for its detail page (its attachments, books-from-october.md §7.2),
 * or null for a malformed or unknown id and for every other kind. */
export async function getStaffJournalEntry(entryId: string, db: Database = defaultDb): Promise<JournalEntryRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entryId)) return null;
  const [row] = await selectJournalRows(db, and(eq(journalEntries.id, entryId), inArray(journalEntries.kind, ["manual", "opening"])), { limit: 1, offset: 0 });
  return row ?? null;
}

/** "Riwayat perubahan" of a journal (D-29): every earlier version it replaced through "Ubah" (walking
 * replaces_entry_id back) with each one's automatic reversal, newest first. Empty for a journal that
 * was never edited. */
export async function getJournalEditHistory(entryId: string, db: Database = defaultDb): Promise<JournalEntryRow[]> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entryId)) return [];
  const rows = await db.execute<{ id: string }>(sql`
    with recursive chain(id, replaces_entry_id, depth) as (
      select j.id, j.replaces_entry_id, 0 from journal_entries j where j.id = ${entryId}
      union all
      select p.id, p.replaces_entry_id, chain.depth + 1 from journal_entries p join chain on p.id = chain.replaces_entry_id where chain.depth < 200
    )
    select c.id from chain c where c.depth > 0
    union
    select r.id from journal_entries r join chain c on r.reverses_entry_id = c.id where c.depth > 0`);
  const ids = [...rows].map((row) => row.id);
  if (ids.length === 0) return [];
  return selectJournalRows(db, inArray(journalEntries.id, ids), { limit: ids.length, offset: 0 });
}

async function selectJournalRows(db: Database, where: SQL | undefined, page: { limit: number; offset: number }): Promise<JournalEntryRow[]> {
  const reverses = alias(journalEntries, "reverses");
  const reversedBy = alias(journalEntries, "reversed_by");
  const replaces = alias(journalEntries, "replaces");
  const replacedBy = alias(journalEntries, "replaced_by");
  const reversedOriginalReplacement = alias(journalEntries, "reversal_target_replaced_by");
  const entries = await db
    .select({
      id: journalEntries.id,
      entryNo: journalEntries.entryNo,
      entryDate: journalEntries.entryDate,
      sourceDate: journalEntries.sourceDate,
      kind: journalEntries.kind,
      description: journalEntries.description,
      sourceType: journalEntries.sourceType,
      sourceEvent: journalEntries.sourceEvent,
      reversesEntryNo: reverses.entryNo,
      reversedByEntryNo: reversedBy.entryNo,
      replacesEntryNo: replaces.entryNo,
      replacedByEntryNo: replacedBy.entryNo,
      replacedById: replacedBy.id,
      reversalTargetReplacedId: reversedOriginalReplacement.id,
      editSourcePath: sourceEditPath(),
      attachmentCount: activeAttachmentCount("journal_entry", sql`"journal_entries"."id"`),
      postedByName: staffUsers.name,
      expenseNo: businessExpenses.expenseNo,
      paymentNo: supplierPayments.paymentNo,
      purchaseId: supplierPayments.purchaseId,
      productionBatchId: supplierPayments.productionBatchId,
    })
    .from(journalEntries)
    .leftJoin(reverses, eq(reverses.id, journalEntries.reversesEntryId))
    .leftJoin(reversedBy, eq(reversedBy.id, journalEntries.reversedByEntryId))
    .leftJoin(replaces, eq(replaces.id, journalEntries.replacesEntryId))
    .leftJoin(replacedBy, eq(replacedBy.replacesEntryId, journalEntries.id))
    .leftJoin(reversedOriginalReplacement, and(eq(journalEntries.kind, "reversal"), eq(reversedOriginalReplacement.replacesEntryId, journalEntries.reversesEntryId)))
    .leftJoin(staffUsers, eq(staffUsers.id, journalEntries.postedByStaffUserId))
    .leftJoin(businessExpenses, and(eq(journalEntries.sourceType, "business_expense"), sql`${businessExpenses.id}::text = ${journalEntries.sourceId}`))
    .leftJoin(supplierPayments, and(eq(journalEntries.sourceType, "supplier_payment"), sql`${supplierPayments.id}::text = ${journalEntries.sourceId}`))
    .where(where)
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.entryNo))
    .limit(page.limit)
    .offset(page.offset);

  const lineRows =
    entries.length === 0
      ? []
      : await db
          .select({
            entryId: journalLines.entryId,
            lineNo: journalLines.lineNo,
            accountCode: journalLines.accountCode,
            accountName: sql<string>`${accounts.name}::text`,
            debit: journalLines.debit,
            credit: journalLines.credit,
            memo: journalLines.memo,
          })
          .from(journalLines)
          .innerJoin(accounts, eq(accounts.code, journalLines.accountCode))
          .where(inArray(journalLines.entryId, entries.map((entry) => entry.id)))
          .orderBy(asc(journalLines.entryId), asc(journalLines.lineNo));

  const closedMonths = entries.length === 0 ? new Set<string>() : await loadClosedMonths(db);
  const linesByEntry = new Map<string, JournalLineRow[]>();
  for (const { entryId, ...line } of lineRows) linesByEntry.set(entryId, [...(linesByEntry.get(entryId) ?? []), line]);

  return entries.map(({ expenseNo, paymentNo, purchaseId, productionBatchId, reversalTargetReplacedId, editSourcePath, ...entry }) => {
    const lines = linesByEntry.get(entry.id) ?? [];
    const active = entry.reversedByEntryNo === null;
    return {
      ...entry,
      isEditReversal: reversalTargetReplacedId !== null,
      // An old journal without files must get one first (every new manual journal has one): no dead-end button.
      canEdit: entry.kind === "manual" && active && entry.attachmentCount > 0 && !closedMonths.has(`${entry.entryDate.slice(0, 7)}-01`),
      editSourceHref: entry.kind === "system" && active && editSourcePath ? editSourcePath.split("/").map(encodeURIComponent).join("/") : null,
      source: sourceRef({ sourceType: entry.sourceType, expenseNo, paymentNo, purchaseId, productionBatchId }),
      lines,
      debitTotal: lines.reduce((total, line) => total + line.debit, 0),
      canReverse: (entry.kind === "manual" || entry.kind === "opening") && entry.reversedByEntryNo === null,
    };
  });
}

export interface AccountOption {
  code: string;
  name: string;
  isActive: boolean;
}

/** Postable accounts (not headers), in chart order, for the account pickers. */
export async function listPostableAccounts(db: Database = defaultDb): Promise<AccountOption[]> {
  return db
    .select({ code: accounts.code, name: sql<string>`${accounts.name}::text`, isActive: accounts.isActive })
    .from(accounts)
    .where(eq(accounts.isHeader, false))
    .orderBy(asc(accounts.sortOrder), asc(accounts.code));
}

export interface PostingIssueRow {
  id: string;
  sourceType: string;
  sourceEvent: string;
  sourceDate: string | null;
  issueCode: string;
  details: Record<string, unknown>;
  lastSeenAt: Date;
  documentNo: string | null;
}

/** Open posting issues (plan §2: never silently skipped), oldest source first, with the total.
 * `month` (a month's first day) keeps the issues dated in that month (the Tutup buku review links,
 * books-from-october.md §7.3). */
export async function listOpenPostingIssues(limit = 20, db: Database = defaultDb, options: { month?: string } = {}): Promise<{ rows: PostingIssueRow[]; totalCount: number }> {
  const open = options.month
    ? and(isNull(postingIssues.resolvedAt), gte(postingIssues.sourceDate, options.month), lte(postingIssues.sourceDate, monthEndOf(options.month)))
    : isNull(postingIssues.resolvedAt);
  const [countRow] = await db.select({ totalCount: sql<number>`count(*)::int` }).from(postingIssues).where(open);
  const rows = await db
    .select({
      id: postingIssues.id,
      sourceType: postingIssues.sourceType,
      sourceEvent: postingIssues.sourceEvent,
      sourceDate: postingIssues.sourceDate,
      issueCode: postingIssues.issueCode,
      details: postingIssues.details,
      lastSeenAt: postingIssues.lastSeenAt,
      documentNo: sql<string | null>`coalesce(${businessExpenses.expenseNo}, ${supplierPayments.paymentNo})`,
    })
    .from(postingIssues)
    .leftJoin(businessExpenses, and(eq(postingIssues.sourceType, "business_expense"), sql`${businessExpenses.id}::text = ${postingIssues.sourceId}`))
    .leftJoin(supplierPayments, and(eq(postingIssues.sourceType, "supplier_payment"), sql`${supplierPayments.id}::text = ${postingIssues.sourceId}`))
    .where(open)
    .orderBy(sql`${postingIssues.sourceDate} asc nulls last`, asc(postingIssues.firstSeenAt))
    .limit(limit);
  return { rows, totalCount: countRow?.totalCount ?? 0 };
}

export type LastPostingRun = PostingRunInfo;

export async function getLastPostingRun(db: Database = defaultDb): Promise<LastPostingRun | null> {
  const [row] = await db
    .select({ status: postingRuns.status, trigger: postingRuns.trigger, startedAt: postingRuns.startedAt, finishedAt: postingRuns.finishedAt })
    .from(postingRuns)
    .orderBy(desc(postingRuns.startedAt))
    .limit(1);
  return row ?? null;
}

/** When the automatic posting (the cron, Session 12) last finished successfully, or null. */
export async function getLastCronPostingSuccess(db: Database = defaultDb): Promise<Date | null> {
  const [row] = await db
    .select({ finishedAt: postingRuns.finishedAt })
    .from(postingRuns)
    .where(and(eq(postingRuns.trigger, "cron"), eq(postingRuns.status, "succeeded")))
    .orderBy(desc(postingRuns.startedAt))
    .limit(1);
  return row?.finishedAt ?? null;
}

/** The posting status line and warning (posting-status.ts) for Jurnal umum and Rekonsiliasi. */
export async function getPostingStatus(db: Database = defaultDb, now: Date = new Date()): Promise<PostingStatus> {
  const [lastRun, lastCron] = await Promise.all([getLastPostingRun(db), getLastCronPostingSuccess(db)]);
  return postingStatus(lastRun, lastCron, now);
}

// ---------- Buku besar ----------

export interface LedgerAccount {
  code: string;
  name: string;
  normalBalance: AccountNormalBalance;
}

export interface LedgerLineRow {
  entryId: string;
  entryNo: string;
  entryDate: string;
  kind: JournalEntryKind;
  description: string;
  memo: string | null;
  debit: number;
  credit: number;
  /** In the account's normal direction: debit − credit for a debit-normal account. */
  balance: number;
}

export interface Ledger {
  account: LedgerAccount;
  /** The range actually shown, kept inside one set of books (books.ts): the opening balance is
   * summed from `range.segmentStart`, so December's trial journals never reach a 2027 balance. */
  range: ReportRange;
  openingBalance: number;
  debitTotal: number;
  creditTotal: number;
  closingBalance: number;
  rows: LedgerLineRow[];
  pagination: Pagination;
}

function lineFilter(filters: LedgerFilters, accountCode: string): SQL {
  const conditions: SQL[] = [sql`l.account_code = ${accountCode}`];
  if (filters.supplierId) conditions.push(sql`l.supplier_id = ${filters.supplierId}`);
  if (filters.channelId) conditions.push(sql`l.channel_id = ${filters.channelId}`);
  return sql.join(conditions, sql` and `);
}

/** One account's ledger for a date range (plan §6), inside the books (books.ts): opening balance from
 * the books start to before `from` (zero at the start; the 1 Oct in-kind contribution is a line of
 * October like any journal), every line in the range with its running balance, and the closing balance. Optional sub-ledger filters by
 * supplier and channel. Lines are in posting order (date, journal number, line). */
export async function getLedger(filters: LedgerFilters, rawPage: string | undefined, rawPerPage: string | undefined, db: Database = defaultDb): Promise<Ledger | null> {
  if (!filters.accountCode) return null;
  const [account] = await db
    .select({ code: accounts.code, name: sql<string>`${accounts.name}::text`, normalBalance: accounts.normalBalance, isHeader: accounts.isHeader })
    .from(accounts)
    .where(eq(accounts.code, filters.accountCode));
  if (!account || account.isHeader) return null;

  // Signed in the account's normal direction.
  const signed = account.normalBalance === "debit" ? sql`(l.debit - l.credit)` : sql`(l.credit - l.debit)`;
  const where = lineFilter(filters, account.code);
  const range = resolveReportRange(filters, await getBooksStart(db));
  const { from, to } = range;

  const [totals] = (await db.execute(sql`
    select
      coalesce(sum(${signed}) filter (where e.entry_date < ${from}), 0)::bigint as opening,
      coalesce(sum(l.debit) filter (where e.entry_date between ${from} and ${to}), 0)::bigint as debit_total,
      coalesce(sum(l.credit) filter (where e.entry_date between ${from} and ${to}), 0)::bigint as credit_total,
      (count(*) filter (where e.entry_date between ${from} and ${to}))::int as line_count
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    where ${where} and e.entry_date >= ${range.segmentStart} and e.entry_date <= ${to}
  `)) as unknown as { opening: string; debit_total: string; credit_total: string; line_count: number }[];

  const openingBalance = Number(totals?.opening ?? 0);
  const debitTotal = Number(totals?.debit_total ?? 0);
  const creditTotal = Number(totals?.credit_total ?? 0);
  const pagination = resolvePagination({ rawPage, rawPerPage, totalCount: totals?.line_count ?? 0 });

  const rows = (await db.execute(sql`
    select * from (
      select
        e.id as entry_id, e.entry_no, e.entry_date::text as entry_date, e.kind, e.description, l.memo,
        l.debit, l.credit,
        ${openingBalance}::bigint + sum(${signed}) over (order by e.entry_date, e.entry_no, l.line_no rows between unbounded preceding and current row) as balance,
        row_number() over (order by e.entry_date, e.entry_no, l.line_no) as position
      from journal_lines l
      join journal_entries e on e.id = l.entry_id
      where ${where} and e.entry_date between ${from} and ${to}
    ) ledger
    where position > ${pagination.offset} and position <= ${pagination.offset + pagination.limit}
    order by position
  `)) as unknown as {
    entry_id: string;
    entry_no: string;
    entry_date: string;
    kind: JournalEntryKind;
    description: string;
    memo: string | null;
    debit: string;
    credit: string;
    balance: string;
  }[];

  return {
    account: { code: account.code, name: account.name, normalBalance: account.normalBalance },
    range,
    openingBalance,
    debitTotal,
    creditTotal,
    closingBalance: openingBalance + (account.normalBalance === "debit" ? debitTotal - creditTotal : creditTotal - debitTotal),
    rows: rows.map((row) => ({
      entryId: row.entry_id,
      entryNo: row.entry_no,
      entryDate: row.entry_date,
      kind: row.kind,
      description: row.description,
      memo: row.memo,
      debit: Number(row.debit),
      credit: Number(row.credit),
      balance: Number(row.balance),
    })),
    pagination,
  };
}

export async function listSupplierOptions(db: Database = defaultDb): Promise<{ id: string; name: string }[]> {
  return db.select({ id: suppliers.id, name: sql<string>`${suppliers.name}::text` }).from(suppliers).orderBy(asc(suppliers.name));
}

export async function listChannelOptions(db: Database = defaultDb): Promise<{ id: ChannelId; name: string }[]> {
  return db.select({ id: channels.id, name: channels.name }).from(channels).orderBy(asc(channels.name));
}
