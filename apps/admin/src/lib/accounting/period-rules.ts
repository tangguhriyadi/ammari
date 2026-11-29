import { isCalendarDate, monthEndOf, nextMonthStart } from "@ammari/accounting";

// Month close rules (docs/plans/accounting.md §7, D-22, D-23; books-from-october.md §4.6, S5). Pure, so
// every refusal is unit-tested; periods.ts re-checks them under the month's exclusive lock. `booksStart`
// is accounting_books.books_start (1 Oct 2026 after migration 0068), read by the caller.
//   - one set of books: no trial month, every month from the books start closes (December 2026 too);
//   - only a month that has ended can be closed (its last Jakarta day is before today);
//   - months close in order: every earlier month since the books start must be closed first, so "the
//     first open month" a late correction lands in (D-23) is always the earliest unfinished month, and
//     a month's open posting issues include every older unposted event;
//   - and reopen in reverse order (the newest closed month first), so the closed months are always an
//     unbroken run from the books start (Session 4 review);
//   - the target date is the 10th of the next month (D-23). Missing it is shown, never blocks. October
//     and November 2026 have none: they had already passed when the books moved to 1 October, and are
//     closed as soon as they are reviewed (A4);
//   - the books' first month (October 2026) waits for the pre-October contribution: while the Saldo
//     awal proposal is non-empty and no contribution journal is active, it cannot close (books-from-
//     october.md §5 step 4, S6). The caller computes `contributionPending` (opening-balance.ts).

export const MAX_PERIOD_REASON_LENGTH = 500;

export const PERIOD_MESSAGES = {
  invalidMonth: "Bulan tidak valid.",
  beforeBooks: "Bulan ini sebelum pembukuan dimulai.",
  notEnded: "Bulan ini belum berakhir, jadi belum bisa ditutup.",
  earlierOpen: (monthLabel: string) => `Tutup ${monthLabel} dulu. Bulan ditutup berurutan.`,
  alreadyClosed: "Bulan ini sudah ditutup.",
  notClosed: "Bulan ini belum ditutup.",
  laterClosed: (monthLabel: string) => `Buka kembali ${monthLabel} dulu. Bulan dibuka kembali dari yang terbaru.`,
  overrideRequired: "Masih ada sumber yang belum bisa dibukukan di bulan ini. Selesaikan dulu, atau tulis alasan untuk tetap menutup.",
  overrideTooLong: `Alasan maksimal ${MAX_PERIOD_REASON_LENGTH} karakter.`,
  reopenReasonRequired: "Alasan membuka kembali wajib diisi.",
  reopenReasonTooLong: `Alasan maksimal ${MAX_PERIOD_REASON_LENGTH} karakter.`,
  postingStale: (count: number) => `Ada ${count} sumber yang belum dibukukan ulang sejak berubah. Jalankan Posting sekarang dulu, lalu tutup bulan.`,
  unbalanced: "Neraca saldo tidak seimbang. Bulan tidak bisa ditutup; hubungi tim aplikasi.",
  contributionPending: "Barang sebelum 1 Oktober belum dibukukan. Bukukan Setoran modal barang 1 Oktober 2026 di Saldo awal dulu.",
} as const;

const MONTH_NAMES = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

/** "2026-10-01" -> "Oktober 2026". */
export function monthLabel(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

export function isMonthStart(value: string): boolean {
  return isCalendarDate(value) && value.endsWith("-01");
}

/** Months that had already passed when the books moved to 1 October 2026 (migration 0068): closed as
 * soon as they are reviewed, with no "by the 10th" target (A4, D-23 added paragraph). */
const CLOSED_ON_REVIEW = new Set(["2026-10-01", "2026-11-01"]);

/** The months the October/November review panel covers on Tutup buku (§7.3), oldest first. */
export const REVIEWED_MONTHS: readonly string[] = [...CLOSED_ON_REVIEW].sort();

/** D-23: the 10th of the next month; null for October and November 2026 (no target, A4). */
export function closeDeadlineOf(month: string): string | null {
  if (CLOSED_ON_REVIEW.has(month)) return null;
  return `${nextMonthStart(month).slice(0, 8)}10`;
}

/** The months the Tutup buku page lists: the books start through the current month (at least the
 * books' first month). */
export function periodMonthsToShow(today: string, booksStart: string): string[] {
  const current = `${today.slice(0, 7)}-01`;
  const last = current > booksStart ? current : booksStart;
  const months: string[] = [];
  for (let month = booksStart; month <= last; month = nextMonthStart(month)) months.push(month);
  return months;
}

export interface PeriodCloseBlockers {
  /** The pre-October contribution proposal is non-empty and not posted (blocks the books' first month). */
  contributionPending?: boolean;
}

/** Why `month` cannot be closed today, or null. `closedMonths` = first days of closed months. */
export function periodCloseRefusal(month: string, today: string, closedMonths: ReadonlySet<string>, booksStart: string, blockers: PeriodCloseBlockers = {}): string | null {
  if (!isMonthStart(month)) return PERIOD_MESSAGES.invalidMonth;
  if (month < booksStart) return PERIOD_MESSAGES.beforeBooks;
  if (closedMonths.has(month)) return PERIOD_MESSAGES.alreadyClosed;
  if (monthEndOf(month) >= today) return PERIOD_MESSAGES.notEnded;
  for (let earlier = booksStart; earlier < month; earlier = nextMonthStart(earlier)) {
    if (!closedMonths.has(earlier)) return PERIOD_MESSAGES.earlierOpen(monthLabel(earlier));
  }
  if (month === booksStart && blockers.contributionPending) return PERIOD_MESSAGES.contributionPending;
  return null;
}

/** Why `month` cannot be reopened, or null: months reopen from the newest back, the mirror of
 * closing in order, so every closed month is always a run from the books start with no open gap. */
export function periodReopenRefusal(month: string, closedMonths: ReadonlySet<string>): string | null {
  if (!isMonthStart(month)) return PERIOD_MESSAGES.invalidMonth;
  if (!closedMonths.has(month)) return PERIOD_MESSAGES.notClosed;
  const later = [...closedMonths].filter((closed) => closed > month).sort();
  const latest = later[later.length - 1];
  return latest ? PERIOD_MESSAGES.laterClosed(monthLabel(latest)) : null;
}

/** An optional written reason (close override): trimmed, null when blank. */
export function normalizeOptionalReason(reason: string | null | undefined): string | null {
  const trimmed = (reason ?? "").trim();
  return trimmed === "" ? null : trimmed;
}
