// One set of books from the books start (docs/plans/books-from-october.md §2, §4.6, release B; D-22).
//
// The official books start on `accounting_books.books_start` (1 October 2026 since migration 0068; read with
// getBooksStart, books-start.ts) with a zero opening balance as of the day before. There is no trial month
// and no second segment any more: every balance is summed from the books start, and a date before it has
// no books at all (nothing is ever posted there: the engine returns `none`, and the journal date floor is
// 2026-10-01). Whatever existed before the start is booked ON the start day as an in-kind capital
// contribution (the one kind = 'opening' journal, Q-3): an ordinary transaction of the first month, never
// a balance of the day before.
//
// The pure helpers take the books start as an argument, so callers pass the value read from the database
// (getBooksStart) rather than a constant. (The opening journal's own date is pinned by a CHECK,
// ACCOUNTING_BOOKS_START; POSTING_START_DATE is only a default for scripts and tests.)

export type BookSegment = "before" | "official";

/** Whether a Jakarta calendar date is in the books (on or after the start) or before them. */
export function bookSegmentOf(date: string, booksStart: string): BookSegment {
  return date < booksStart ? "before" : "official";
}

/** The first day balances through `date` are summed from: the books start, or the date itself when it
 * is before the books (an empty window: nothing is posted before the start). */
export function segmentStartOf(date: string, booksStart: string): string {
  return bookSegmentOf(date, booksStart) === "official" ? booksStart : date;
}

/** True when one date is before the books and the other is in them. A void dated in the books never
 * negates an original from before them (nothing was journaled there). */
export function crossesCutover(originalDate: string, laterDate: string, booksStart: string): boolean {
  return bookSegmentOf(originalDate, booksStart) !== bookSegmentOf(laterDate, booksStart);
}

export interface ReportRange {
  from: string;
  to: string;
  /** Balances before `from` are summed from here (the books start). */
  segmentStart: string;
  segment: BookSegment;
  /** `from` was moved to the books start. */
  adjusted: boolean;
  /** accounting_books.books_start the range was resolved against. */
  booksStart: string;
}

/** A report range inside the books: a range reaching into them starts no earlier than the books start; a
 * range wholly before the start is kept (and is empty). `from <= to` is assumed (the filters swap a
 * reversed range). */
export function resolveReportRange(range: { from: string; to: string }, booksStart: string): ReportRange {
  const segment = bookSegmentOf(range.to, booksStart);
  const start = segment === "before" ? range.from : booksStart;
  const from = range.from < start ? start : range.from;
  return { from, to: range.to, segmentStart: start, segment, adjusted: from !== range.from, booksStart };
}
