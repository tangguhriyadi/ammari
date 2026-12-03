ALTER TABLE "journal_entries" ADD COLUMN "replaces_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_replaces_entry_id_fk" FOREIGN KEY ("replaces_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_replaces_entry_id_unique" UNIQUE("replaces_entry_id");--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_replaces_check" CHECK ("journal_entries"."replaces_entry_id" is null or ("journal_entries"."kind" = 'manual' and "journal_entries"."replaces_entry_id" <> "journal_entries"."id"));--> statement-breakpoint

-- ---- Hand-authored below (docs/plans/accounting-decisions.md D-29) ---------------------------------------------
-- Backward-compatible with the previous release: it never writes replaces_entry_id (NULL passes every rule
-- here) and it never changes an attachment in a closed month through its own UI except "Batalkan" and
-- "Ubah keterangan", which this migration now refuses there (D-29 narrows D-27: after a month is closed an
-- attachment can only be added).

-- ---- journal_entries_replacement_check -------------------------------------------------------------------------
-- At commit: a journal that replaces another ("Ubah jurnal") was posted in the same transaction that reversed
-- its original, and that reversal is dated in the original's own month (so the original's month was open:
-- insertReversal moves a reversal to the first open month only when the original's month is closed). Both
-- journals' created_at are forced to now(), the transaction start (journal_entries_guard_insert), so equal
-- created_at means the same transaction. The original is a manual journal (an opening or system journal is
-- never "edited"; a reversal can never be replaced).
CREATE OR REPLACE FUNCTION journal_entries_replacement_check()
RETURNS trigger AS $$
DECLARE
  original record;
  reversal record;
BEGIN
  SELECT j.kind, j.entry_no, j.entry_date, j.reversed_by_entry_id INTO original FROM journal_entries j WHERE j.id = NEW.replaces_entry_id;
  IF NOT FOUND THEN
    RETURN NULL; -- left to the FK
  END IF;
  IF original.kind <> 'manual' THEN
    RAISE EXCEPTION 'journal_entries %: only a manual journal can be replaced (% is a % journal)', NEW.entry_no, original.entry_no, original.kind
      USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_entries_replacement', TABLE = 'journal_entries';
  END IF;
  SELECT r.entry_date, r.created_at INTO reversal FROM journal_entries r WHERE r.id = original.reversed_by_entry_id;
  IF NOT FOUND OR reversal.created_at <> NEW.created_at OR reversal.entry_date <> original.entry_date THEN
    RAISE EXCEPTION 'journal_entries %: the journal it replaces (%) must be reversed in the same transaction, dated in its own month', NEW.entry_no, original.entry_no
      USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_entries_replacement', TABLE = 'journal_entries';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE CONSTRAINT TRIGGER journal_entries_replacement_check AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.replaces_entry_id IS NOT NULL)
  EXECUTE FUNCTION journal_entries_replacement_check();
--> statement-breakpoint

-- ---- record_attachments_guard_period ---------------------------------------------------------------------------
-- D-29: "Ubah keterangan", "Hapus" and "Ganti file" (a void) only while the record's month is open; after it is
-- closed an attachment can only be added (an INSERT, never checked here). The record's month is the date its
-- journal counts on: expense_date, paid_at, purchased_at, a journal's entry_date. A purchase's notas (PO) have
-- no month of their own and are left as they were. The month's lock is taken SHARED (the
-- accounting_assert_period_open idiom, 0049), so a close waits for this write and the write sees a close that
-- committed first; any isolation level but READ COMMITTED is refused (record_attachments_guard_count already
-- requires it for a void).
CREATE OR REPLACE FUNCTION record_attachments_guard_period()
RETURNS trigger AS $$
DECLARE
  record_date date;
  period_status text;
BEGIN
  IF NEW.target_type = 'purchase'
     OR (ROW(NEW.voided_at, NEW.voided_by_staff_user_id, NEW.void_reason) IS NOT DISTINCT FROM ROW(OLD.voided_at, OLD.voided_by_staff_user_id, OLD.void_reason)
         AND ROW(NEW.description, NEW.description_updated_at, NEW.description_updated_by_staff_user_id)
             IS NOT DISTINCT FROM ROW(OLD.description, OLD.description_updated_at, OLD.description_updated_by_staff_user_id)) THEN
    RETURN NEW;
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'record_attachments: changed only at READ COMMITTED isolation (this transaction is %), so the closed-month check reads the current status', current_setting('transaction_isolation')
      USING ERRCODE = 'check_violation', CONSTRAINT = 'record_attachments_period_open', TABLE = 'record_attachments';
  END IF;
  CASE NEW.target_type
    WHEN 'business_expense' THEN
      SELECT e.expense_date INTO record_date FROM business_expenses e WHERE e.id = NEW.business_expense_id;
    WHEN 'supplier_payment' THEN
      SELECT p.paid_at INTO record_date FROM supplier_payments p WHERE p.id = NEW.supplier_payment_id;
    WHEN 'legacy_purchase_fabric' THEN
      SELECT m.purchased_at INTO record_date FROM fabric_stock_movements m WHERE m.id = NEW.fabric_stock_movement_id;
    WHEN 'legacy_purchase_accessory' THEN
      SELECT m.purchased_at INTO record_date FROM accessory_movements m WHERE m.id = NEW.accessory_movement_id;
    WHEN 'journal_entry' THEN
      SELECT j.entry_date INTO record_date FROM journal_entries j WHERE j.id = NEW.journal_entry_id;
    ELSE
      record_date := NULL;
  END CASE;
  IF record_date IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('ammari.fiscal_period'), accounting_period_lock_key(record_date));
  SELECT status INTO period_status FROM fiscal_periods WHERE month = date_trunc('month', record_date)::date;
  IF period_status = 'closed' THEN
    RAISE EXCEPTION 'record_attachments row %: the month % of its % is closed; only a new attachment can be added', OLD.id, to_char(record_date, 'YYYY-MM'), NEW.target_type
      USING ERRCODE = 'check_violation', CONSTRAINT = 'record_attachments_period_open', TABLE = 'record_attachments';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE TRIGGER record_attachments_guard_period BEFORE UPDATE ON "record_attachments" FOR EACH ROW
  EXECUTE FUNCTION record_attachments_guard_period();
