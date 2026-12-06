import "server-only";
import { midtransPayoutCoverage } from "@ammari/db/schema";
import { inReadCommitted, type Database } from "../ledger-write";
import { hasActiveMidtransPayoutJournal, lockMidtransPayout } from "../midtrans-payout-loaders";

// Writing a coverage row ("booked by hand; W12 never posts it", docs/plans/midtrans-payout-email.md §5.4, §8). The
// one server-side path for "Tandai sudah dicatat manual" / "Tandai payout manual" (Session 5 builds the actions on
// top): under the per-payout advisory lock (§7 "Concurrency"), refused while the payout's W12 journal is still
// active ("Batalkan pembukuan dulu"). Migration 0073's trigger refuses the same thing in the database.

/** The payout still has an active W12 journal: void it ("Batalkan pembukuan") first. */
export class MidtransPayoutActiveJournalError extends Error {
  readonly code = "midtrans_payout_active_journal";
  constructor(readonly payoutId: string) {
    super(`Midtrans payout ${payoutId} still has an active posting-runner journal; void it before marking it manual`);
    this.name = "MidtransPayoutActiveJournalError";
  }
}

export interface MidtransPayoutCoverageInput {
  payoutId: string;
  note: string;
  markedByStaffUserId: string;
}

/** Inserts the coverage row. Returns false when the payout was already covered (nothing changed). Throws
 * MidtransPayoutActiveJournalError while a W12 journal is active. Runs in its own READ COMMITTED transaction (a
 * savepoint inside the caller's), so the lock covers the check and the insert. */
export async function insertMidtransPayoutCoverage(db: Database, input: MidtransPayoutCoverageInput): Promise<boolean> {
  return inReadCommitted(db, async (tx) => {
    await lockMidtransPayout(tx, input.payoutId);
    if (await hasActiveMidtransPayoutJournal(tx, input.payoutId)) throw new MidtransPayoutActiveJournalError(input.payoutId);
    const inserted = await tx
      .insert(midtransPayoutCoverage)
      .values({ payoutId: input.payoutId, note: input.note.trim(), markedByStaffUserId: input.markedByStaffUserId })
      .onConflictDoNothing()
      .returning({ payoutId: midtransPayoutCoverage.payoutId });
    return inserted.length > 0;
  });
}
