import type { ReportRange } from "@ammari/accounting";
import { formatDay } from "./format";

// Text shared by the Neraca saldo page and its PDF/Excel exports (docs/plans/accounting.md §6,
// Session 4), so all three say the same thing about the books start (books-from-october.md §4.6).

export const TRIAL_BALANCE_TITLE = "Neraca Saldo";

export function trialBalancePeriodLabel(range: Pick<ReportRange, "from" | "to">): string {
  return `${formatDay(range.from)} s.d. ${formatDay(range.to)}`;
}

/** Notes about the books start (books.ts), or none. */
export function trialBalanceNotes(range: ReportRange): string[] {
  const notes: string[] = [];
  if (range.segment === "before") notes.push(`Pembukuan dimulai ${formatDay(range.booksStart)}; sebelum tanggal itu tidak ada jurnal.`);
  if (range.adjusted) notes.push(`Periode dimulai ${formatDay(range.booksStart)} karena pembukuan dimulai pada tanggal itu.`);
  if (range.segment === "official" && range.from === range.booksStart) notes.push(`Saldo awal per ${formatDay(dayBefore(range.booksStart))} nol. Barang yang sudah ada sebelumnya dibukukan sebagai setoran modal barang pada ${formatDay(range.booksStart)}.`);
  return notes;
}

/** "2026-10-01" -> "2026-09-30". */
function dayBefore(date: string): string {
  const ms = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) - 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function trialBalanceFileName(range: Pick<ReportRange, "from" | "to">, format: "pdf" | "xlsx"): string {
  return `neraca-saldo-${range.from}-${range.to}.${format}`;
}
