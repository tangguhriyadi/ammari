import "server-only";
import { loadClosedMonths } from "@ammari/accounting/ledger-write";
import { defaultDb, type Database } from "@/lib/db";

/** First days of the closed months, so a page can show "Bulan sudah ditutup" instead of "Ubah".
 * Display only: migration 0067's triggers decide at write time. */
export function listClosedMonths(db: Database = defaultDb): Promise<Set<string>> {
  return loadClosedMonths(db);
}
