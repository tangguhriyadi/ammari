import "server-only";
import { eq } from "drizzle-orm";
import { accountingBooks } from "@ammari/db/schema";
import { isCalendarDate } from "./dates";
import type { Database } from "./ledger-write";

// The books start (docs/plans/books-from-october.md §3.1, §4.1, release A): the first day the engine
// posts, read from the one `accounting_books` row (migration 0066) instead of a constant, so a migration
// can move it and every release from this one on reads the same value. POSTING_START_DATE (dates.ts)
// stays only as the pure rules' test default.

/** accounting_books.books_start ("YYYY-MM-DD"). Throws when the row is missing or malformed: the runner
 * must never guess a start (a wrong one would post or unpost whole months). */
export async function getBooksStart(db: Database): Promise<string> {
  const rows = await db.select({ booksStart: accountingBooks.booksStart }).from(accountingBooks).where(eq(accountingBooks.id, 1));
  const booksStart = rows[0]?.booksStart;
  if (booksStart === undefined) throw new Error("accounting_books has no row (migration 0066 inserts it); refusing to guess the books start");
  if (!isCalendarDate(booksStart)) throw new Error(`accounting_books.books_start is not a calendar date: ${JSON.stringify(booksStart)}`);
  return booksStart;
}
