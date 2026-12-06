-- docs/plans/midtrans-payout-email.md §7 "Concurrency", §8 "Tandai sudah dicatat manual": marking a payout as booked
-- by hand is refused while its W12 journal is still active ("Batalkan pembukuan dulu"). The server-side check lives
-- in @ammari/accounting (midtrans-payout/coverage.ts); this trigger is the database backstop, the mirror of 0071's
-- journal_entries_midtrans_payout_guard.
--
-- Expand-only: one new function and one new BEFORE INSERT trigger on midtrans_payout_coverage, a table no deployed
-- release writes (only 0071's seed did, and it does not re-run). Rollback onto this schema is safe.
--
-- It takes the same per-payout advisory lock as ingest, the admin actions, the posting runner (before any W12
-- write) and the 0071 journal guard, so a W12 journal and a coverage row for the same payout can never both commit:
-- whichever transaction locks first wins, and the other sees its committed row (READ COMMITTED: the EXISTS below
-- takes its snapshot after the lock is granted).
CREATE OR REPLACE FUNCTION midtrans_payout_coverage_active_guard()
RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('midtrans_payout:' || NEW.payout_id));
  IF EXISTS (
    SELECT 1 FROM journal_entries j
    WHERE j.source_type = 'midtrans_payout' AND j.source_id = NEW.payout_id AND j.source_event = 'paid_out'
      AND j.kind = 'system' AND j.reversed_by_entry_id IS NULL
  ) THEN
    RAISE EXCEPTION 'midtrans_payout_coverage: payout % still has an active posting-runner journal; void it first', NEW.payout_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'midtrans_payout_coverage_no_active_journal', TABLE = 'midtrans_payout_coverage';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER midtrans_payout_coverage_active_guard BEFORE INSERT ON "midtrans_payout_coverage" FOR EACH ROW
  EXECUTE FUNCTION midtrans_payout_coverage_active_guard();
