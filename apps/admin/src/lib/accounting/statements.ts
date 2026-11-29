import "server-only";
import { sql } from "drizzle-orm";
import { bookSegmentOf, monthStartOf, nextMonthStart, resolveReportRange, segmentStartOf, type BookSegment, type ReportRange } from "@ammari/accounting";
import { getBooksStart } from "@ammari/accounting/runner";
import { PAID_FROM_MAPPING_KEYS, RECEIVED_INTO_OWNER_PERSONAL_MAPPING_KEY, type AccountType, type CashFlowGroup } from "@ammari/db/schema";
import { defaultDb, writeAuditLog, type Database } from "@/lib/db";
import { CHANNEL_DISPLAY_NAMES } from "@/lib/orders/channel-label";
import type { DateRange, IncomeStatementView } from "./filters";
import { formatDay } from "./format";
import {
  allocateCashFlow,
  buildBalanceSheet,
  buildCashFlowStatement,
  buildIncomeStatement,
  type BalanceSheetFigures,
  type CashFlowFigures,
  type IncomeStatementFigures,
  type Statement,
  type StatementAccount,
  type StatementColumn,
} from "./statement-layout";
import { IS_CLOSING_SQL, IS_OPENING_SQL } from "./trial-balance";

// Neraca, Laba rugi and Arus kas (docs/plans/accounting.md §6, Session 10): the database half.
// Every figure is summed from the books start (books.ts, accounting_books.books_start: 1 Oct 2026 since
// migration 0068, books-from-october.md §4.6), whose opening balance (30 Sep 2026) is zero. The 1 Oct
// in-kind capital contribution (the one kind = 'opening' journal, Q-3) is an October transaction: in
// October's movements and balances, never in the 30 Sep comparative. In Arus kas only its cash lines (if
// any) are a cash flow (financing, setoran modal); the rest is the non-cash note "setoran modal dalam
// bentuk barang". Entries are dated by entry_date, exactly as Neraca saldo and Buku besar, so the
// statements tie out to them.


function num(value: string | number | null | undefined): number {
  const amount = Number(value ?? 0);
  // A report never prints a rounded figure.
  if (!Number.isSafeInteger(amount)) throw new Error("accounting report amount overflow");
  return amount;
}

export async function loadStatementAccounts(db: Database): Promise<StatementAccount[]> {
  const rows = (await db.execute(sql`
    select code, name::text as name, type, parent_code, is_header, is_active, cash_flow_group
    from accounts order by sort_order, code
  `)) as unknown as { code: string; name: string; type: AccountType; parent_code: string | null; is_header: boolean; is_active: boolean; cash_flow_group: CashFlowGroup }[];
  return rows.map((row) => ({ code: row.code, name: row.name, type: row.type, parentCode: row.parent_code, isHeader: row.is_header, isActive: row.is_active, cashFlowGroup: row.cash_flow_group }));
}

/** Σ debit − credit per account for entries dated in [segmentStart, asOf]. */
async function balancesThrough(db: Database, segmentStart: string, asOf: string): Promise<Map<string, number>> {
  const rows = (await db.execute(sql`
    select l.account_code, sum(l.debit - l.credit)::bigint as net
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    where e.entry_date >= ${segmentStart} and e.entry_date <= ${asOf}
    group by l.account_code
  `)) as unknown as { account_code: string; net: string }[];
  return new Map(rows.map((row) => [row.account_code, num(row.net)]));
}

function columnsMap(maps: Map<string, number>[]): Map<string, number[]> {
  const result = new Map<string, number[]>();
  maps.forEach((map, index) => {
    for (const [code, value] of map) {
      const values = result.get(code) ?? maps.map(() => 0);
      values[index] = value;
      result.set(code, values);
    }
  });
  return result;
}

// ---------- Neraca ----------

export type Comparison = { kind: "date"; asOf: string } | { kind: "opening"; asOf: string } | { kind: "none" };

/** What the Neraca is compared to: the end of the previous month. In the books' first month (October
 * 2026) that is the opening balance as of the day before the start (30 Sep 2026), which is zero: the
 * 1 Oct in-kind contribution is dated in October, never in it. Before the books: nothing. */
export function balanceSheetComparison(asOf: string, booksStart: string): Comparison {
  if (bookSegmentOf(asOf, booksStart) !== "official") return { kind: "none" };
  const previousMonthEnd = dayBefore(monthStartOf(asOf));
  if (previousMonthEnd < booksStart) return { kind: "opening", asOf: dayBefore(booksStart) };
  return { kind: "date", asOf: previousMonthEnd };
}

/** "2027-01-01" -> "2026-12-31". */
export function dayBefore(date: string): string {
  const ms = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) - 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

export interface BalanceSheetReport {
  kind: "balance_sheet";
  asOf: string;
  segment: BookSegment;
  segmentStart: string;
  booksStart: string;
  comparison: Comparison;
  statement: Statement & { figures: BalanceSheetFigures };
  generatedAt: Date;
}

export async function getBalanceSheet(asOf: string, db: Database = defaultDb, now: Date = new Date()): Promise<BalanceSheetReport> {
  const booksStart = await getBooksStart(db);
  const segment = bookSegmentOf(asOf, booksStart);
  const segmentStart = segmentStartOf(asOf, booksStart);
  const comparison = balanceSheetComparison(asOf, booksStart);
  const [accounts, current, previous] = await Promise.all([
    loadStatementAccounts(db),
    balancesThrough(db, segmentStart, asOf),
    // The opening comparative (the day before the books start) sums an empty window: zero.
    comparison.kind === "none" ? Promise.resolve(null) : balancesThrough(db, segmentStart, comparison.asOf),
  ]);
  const columns: StatementColumn[] = [{ key: asOf, label: formatDay(asOf) }];
  if (comparison.kind === "date") columns.push({ key: comparison.asOf, label: formatDay(comparison.asOf) });
  if (comparison.kind === "opening") columns.push({ key: "opening", label: `Saldo awal ${formatDay(comparison.asOf)}` });
  const statement = buildBalanceSheet(accounts, columnsMap(previous ? [current, previous] : [current]), columns);
  return { kind: "balance_sheet", asOf, segment, segmentStart, booksStart, comparison, statement, generatedAt: now };
}

// ---------- Laba rugi ----------

export type { IncomeStatementView } from "./filters";

export interface IncomeStatementReport {
  kind: "income_statement";
  range: ReportRange;
  view: IncomeStatementView;
  /** "Per bulan" over more than MAX_MONTH_COLUMNS months: the range was shortened. */
  monthsClamped: boolean;
  statement: Statement & { figures: IncomeStatementFigures };
  generatedAt: Date;
}

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const monthLabel = (month: string) => `${MONTH_LABELS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
/** Lines without a channel (most expenses, manual journals). */
export const NO_CHANNEL_KEY = "none";

/** Σ debit − credit per account (and per column key) for the period's movements: entries dated
 * in [from, to], the 1 Oct in-kind contribution included (an October transaction; its lines are
 * normally balance-sheet only), never a year-end closing. */
async function periodMovements(db: Database, range: ReportRange, view: IncomeStatementView) {
  const columnKey =
    view === "month" ? sql`to_char(e.entry_date, 'YYYY-MM')` : view === "channel" ? sql`coalesce(l.channel_id, ${NO_CHANNEL_KEY})` : sql`'total'`;
  return (await db.execute(sql`
    select l.account_code, ${columnKey} as column_key, sum(l.debit - l.credit)::bigint as net
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    left join journal_entries reversed on reversed.id = e.reverses_entry_id
    where e.entry_date >= ${range.from} and e.entry_date <= ${range.to} and not ${IS_CLOSING_SQL}
    group by l.account_code, column_key
  `)) as unknown as { account_code: string; column_key: string; net: string }[];
}

async function channelColumns(db: Database, used: ReadonlySet<string>): Promise<StatementColumn[]> {
  const rows = (await db.execute(sql`select id, name from channels order by id`)) as unknown as { id: string; name: string }[];
  const columns = rows.filter((row) => used.has(row.id)).map((row) => ({ key: row.id, label: CHANNEL_DISPLAY_NAMES[row.id] ?? row.name }));
  if (used.has(NO_CHANNEL_KEY)) columns.push({ key: NO_CHANNEL_KEY, label: "Tanpa saluran" });
  return columns;
}

function monthColumns(range: ReportRange): StatementColumn[] {
  const columns: StatementColumn[] = [];
  for (let month = monthStartOf(range.from); month <= range.to; month = nextMonthStart(month)) columns.push({ key: month.slice(0, 7), label: monthLabel(month) });
  return columns;
}

/** "Per bulan" shows at most this many month columns: a longer range starts this many months
 * before its last month (a page or file with hundreds of columns is useless). */
export const MAX_MONTH_COLUMNS = 12;

/** The first day `MAX_MONTH_COLUMNS` months back from `to`'s month, or `from` when later. */
export function clampMonthRange(range: DateRange): DateRange {
  let start = monthStartOf(range.to);
  for (let index = 1; index < MAX_MONTH_COLUMNS; index += 1) start = monthStartOf(dayBefore(start));
  return range.from < start ? { from: start, to: range.to } : range;
}

export async function getIncomeStatement(requested: DateRange, view: IncomeStatementView = "total", db: Database = defaultDb, now: Date = new Date()): Promise<IncomeStatementReport> {
  const monthsClamped = view === "month" && clampMonthRange(requested).from !== requested.from;
  const range = resolveReportRange(view === "month" ? clampMonthRange(requested) : requested, await getBooksStart(db));
  const [accounts, rows] = await Promise.all([loadStatementAccounts(db), periodMovements(db, range, view)]);
  let columns: StatementColumn[];
  if (view === "total") columns = [{ key: "total", label: "Jumlah" }];
  else {
    const parts = view === "month" ? monthColumns(range) : await channelColumns(db, new Set(rows.map((row) => row.column_key)));
    columns = [...parts, { key: "total", label: "Jumlah" }];
  }
  const index = new Map(columns.map((column, position) => [column.key, position]));
  const totalIndex = columns.length - 1;
  const movements = new Map<string, number[]>();
  for (const row of rows) {
    const values = movements.get(row.account_code) ?? columns.map(() => 0);
    const position = index.get(row.column_key);
    if (view !== "total" && position !== undefined) values[position]! += num(row.net);
    values[totalIndex]! += num(row.net);
    movements.set(row.account_code, values);
  }
  return { kind: "income_statement", range, view, monthsClamped, statement: buildIncomeStatement(accounts, movements, columns), generatedAt: now };
}

// ---------- Arus kas ----------

/** Arus kas "Transaksi nonkas" (books-from-october.md §4.2, Q-8): money that moved outside the
 * business's cash accounts, so it is in no cash flow above. Both are on their normal side. */
export interface CashFlowNonCash {
  /** Costs the owner paid from a personal account: credits to the paid_from.owner_personal target
   * (3-1001 Modal pemilik) in journals without a cash line, less their reversals. */
  ownerPaid: number;
  /** Money received into the owner's personal account: debits to the received_into.owner_personal
   * target (3-1002 Prive) in journals without a cash line, less their reversals. */
  priveReceipts: number;
  /** The 1 Oct in-kind capital contribution (the opening journal, Q-3): its non-cash, non-equity
   * lines (stock, equipment, balances held outside Kas and Bank), less a reversal of it. Its cash
   * lines, if any, are a financing cash flow instead (setoran modal tunai). */
  inKindContribution: number;
}

export interface CashFlowReport {
  kind: "cash_flow";
  range: ReportRange;
  statement: Statement & { figures: CashFlowFigures };
  nonCash: CashFlowNonCash;
  generatedAt: Date;
}

/** The non-cash totals of Arus kas within the range. ownerPaid and priveReceipts: every movement of
 * owner equity that did not go through a cash account (owner-funded expenses, payments and legacy
 * purchases, Prive receipts, and a manual journal of the same kind, on purpose: all are non-cash owner
 * transactions). The accounts are the mapping targets plus the system Modal pemilik / Prive accounts,
 * so a remap or a deleted mapping never hides journals already posted. The opening journal (the 1 Oct
 * in-kind contribution) is left out of those two and reported on its own as inKindContribution; the
 * year-end closing (Prive → Modal pemilik) is not an owner transaction of the period and is left out,
 * as are reversals of either. */
async function cashFlowNonCash(db: Database, range: ReportRange): Promise<CashFlowNonCash> {
  const [contribution] = (await db.execute(sql`
    select coalesce(sum(l.debit - l.credit), 0)::bigint as in_kind
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    left join journal_entries reversed on reversed.id = e.reverses_entry_id
    join accounts a on a.code = l.account_code
    where e.entry_date >= ${range.from} and e.entry_date <= ${range.to} and ${IS_OPENING_SQL}
      and a.cash_flow_group <> 'cash' and a.type <> 'equity'
  `)) as unknown as { in_kind: string }[];
  const [row] = (await db.execute(sql`
    select
      coalesce(sum(l.credit - l.debit) filter (where l.account_code in (
        select account_code from account_mappings where mapping_key = ${PAID_FROM_MAPPING_KEYS.owner_personal}
        union select code from accounts where system_key = 'equity.owner_capital')), 0)::bigint as owner_paid,
      coalesce(sum(l.debit - l.credit) filter (where l.account_code in (
        select account_code from account_mappings where mapping_key = ${RECEIVED_INTO_OWNER_PERSONAL_MAPPING_KEY}
        union select code from accounts where system_key = 'equity.drawings')), 0)::bigint as prive_receipts
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    left join journal_entries reversed on reversed.id = e.reverses_entry_id
    where e.entry_date >= ${range.from} and e.entry_date <= ${range.to} and not ${IS_OPENING_SQL} and not ${IS_CLOSING_SQL}
      and not exists (select 1 from journal_lines c join accounts ca on ca.code = c.account_code where c.entry_id = e.id and ca.cash_flow_group = 'cash')
  `)) as unknown as { owner_paid: string; prive_receipts: string }[];
  return { ownerPaid: num(row?.owner_paid), priveReceipts: num(row?.prive_receipts), inKindContribution: num(contribution?.in_kind) };
}

export async function getCashFlow(requested: DateRange, db: Database = defaultDb, now: Date = new Date()): Promise<CashFlowReport> {
  const range = resolveReportRange(requested, await getBooksStart(db));
  const [accounts, lines, contributionCash, ownerCapital, opening, closing, nonCash] = await Promise.all([
    loadStatementAccounts(db),
    db.execute(sql`
      select l.entry_id::text as entry_id, l.account_code, (l.debit - l.credit)::bigint as net
      from journal_lines l
      join journal_entries e on e.id = l.entry_id
      left join journal_entries reversed on reversed.id = e.reverses_entry_id
      where e.entry_date >= ${range.from} and e.entry_date <= ${range.to} and not ${IS_OPENING_SQL}
        and exists (select 1 from journal_lines c join accounts ca on ca.code = c.account_code where c.entry_id = e.id and ca.cash_flow_group = 'cash')
    `) as unknown as Promise<{ entry_id: string; account_code: string; net: string }[]>,
    // The 1 Oct contribution's cash lines (Kas held on 30 Sep, brought in): cash moved by the owner.
    db.execute(sql`
      select l.entry_id::text as entry_id, l.account_code, (l.debit - l.credit)::bigint as net
      from journal_lines l
      join journal_entries e on e.id = l.entry_id
      left join journal_entries reversed on reversed.id = e.reverses_entry_id
      join accounts a on a.code = l.account_code and a.cash_flow_group = 'cash'
      where e.entry_date >= ${range.from} and e.entry_date <= ${range.to} and ${IS_OPENING_SQL}
    `) as unknown as Promise<{ entry_id: string; account_code: string; net: string }[]>,
    db.execute(sql`select code from accounts where system_key = 'equity.owner_capital'`) as unknown as Promise<{ code: string }[]>,
    // Opening cash: everything in the books before `from` (zero at the books start).
    db.execute(sql`
      select l.account_code, sum(l.debit - l.credit)::bigint as net
      from journal_lines l
      join journal_entries e on e.id = l.entry_id
      join accounts a on a.code = l.account_code and a.cash_flow_group = 'cash'
      where e.entry_date >= ${range.segmentStart} and e.entry_date < ${range.from}
      group by l.account_code
    `) as unknown as Promise<{ account_code: string; net: string }[]>,
    balancesThrough(db, range.segmentStart, range.to),
    cashFlowNonCash(db, range),
  ]);
  const accountInfo = new Map(accounts.map((account) => [account.code, account]));
  // The contribution's cash part is explained by Modal pemilik alone (financing): its goods lines are
  // the non-cash note, never an operating or investing outflow that did not happen.
  const ownerCapitalCode = ownerCapital[0]?.code;
  const contributionLines = contributionCash.flatMap((line) => {
    const net = num(line.net);
    if (net === 0) return [];
    if (!ownerCapitalCode) throw new Error("system account equity.owner_capital is missing from the chart of accounts");
    return [
      { entryId: line.entry_id, accountCode: line.account_code, net },
      { entryId: line.entry_id, accountCode: ownerCapitalCode, net: -net },
    ];
  });
  const allocation = allocateCashFlow(
    [...lines.map((line) => ({ entryId: line.entry_id, accountCode: line.account_code, net: num(line.net) })), ...contributionLines],
    accountInfo,
  );
  const openingByCode = new Map(opening.map((row) => [row.account_code, num(row.net)]));
  const cashBalances = new Map<string, [number, number]>();
  for (const account of accounts) {
    if (account.cashFlowGroup !== "cash" || account.isHeader) continue;
    cashBalances.set(account.code, [openingByCode.get(account.code) ?? 0, closing.get(account.code) ?? 0]);
  }
  const column = { key: "total", label: "Jumlah" };
  return { kind: "cash_flow", range, statement: buildCashFlowStatement(accounts, allocation, cashBalances, column), nonCash, generatedAt: now };
}

// ---------- Downloads (Log Aktivitas, like Neraca saldo) ----------

export type StatementReport = BalanceSheetReport | IncomeStatementReport | CashFlowReport;
export type StatementFormat = "pdf" | "xlsx";

/** Audited once the file exists: the report, its period and format, never a figure. */
export async function recordStatementDownload(actorStaffUserId: string, report: StatementReport, format: StatementFormat, db: Database = defaultDb): Promise<void> {
  const balanced = report.statement.checks.every((check) => check.ok);
  switch (report.kind) {
    case "balance_sheet":
      await writeAuditLog(db, {
        actorStaffUserId,
        action: "download",
        entityType: "balance_sheet",
        entityId: report.asOf,
        after: { format, asOf: report.asOf, comparison: report.comparison.kind, balanced },
      });
      return;
    case "income_statement":
      await writeAuditLog(db, {
        actorStaffUserId,
        action: "download",
        entityType: "income_statement",
        entityId: `${report.range.from}_${report.range.to}`,
        after: { format, from: report.range.from, to: report.range.to, view: report.view, balanced },
      });
      return;
    case "cash_flow":
      await writeAuditLog(db, {
        actorStaffUserId,
        action: "download",
        entityType: "cash_flow_statement",
        entityId: `${report.range.from}_${report.range.to}`,
        after: { format, from: report.range.from, to: report.range.to, balanced },
      });
      return;
  }
}
