CREATE TABLE "midtrans_payout_coverage" (
	"payout_id" text PRIMARY KEY NOT NULL,
	"note" text NOT NULL,
	"marked_by_staff_user_id" uuid,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "midtrans_payout_coverage_payout_id_check" CHECK ("midtrans_payout_coverage"."payout_id" ~ '^P[0-9]{6,20}$'),
	CONSTRAINT "midtrans_payout_coverage_note_check" CHECK (char_length(btrim("midtrans_payout_coverage"."note")) between 3 and 500)
);
--> statement-breakpoint
CREATE TABLE "midtrans_payout_coverage_journals" (
	"payout_id" text NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	CONSTRAINT "midtrans_payout_coverage_journals_pkey" PRIMARY KEY("payout_id","journal_entry_id")
);
--> statement-breakpoint
CREATE TABLE "midtrans_payout_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ingest_route" text NOT NULL,
	"uploaded_by_staff_user_id" uuid,
	"raw_sha256" text NOT NULL,
	"raw_mime" "bytea",
	"raw_purged_at" timestamp with time zone,
	"message_id" text,
	"email_date" timestamp with time zone,
	"dkim_domain" text,
	"dkim_selector" text,
	"auth_details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"reject_reason" text,
	"review_reason" text,
	"parse_problems" text[],
	"payout_id" text,
	"gross_sen" bigint,
	"mdr_sen" bigint,
	"transaction_fee_sen" bigint,
	"refund_sen" bigint,
	"transfer_fee_sen" bigint,
	"net_sen" bigint,
	"dest_bank_name" text,
	"dest_account_name" text,
	"dest_branch" text,
	"dest_account_last4" text,
	"reviewed_by_staff_user_id" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"remainder_account_code" text,
	"remainder_amount" bigint,
	"voided_by_staff_user_id" uuid,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	CONSTRAINT "midtrans_payout_emails_raw_sha256_unique" UNIQUE("raw_sha256"),
	CONSTRAINT "midtrans_payout_emails_ingest_route_check" CHECK ("midtrans_payout_emails"."ingest_route" in ('email_worker', 'upload')),
	CONSTRAINT "midtrans_payout_emails_uploaded_by_check" CHECK (("midtrans_payout_emails"."ingest_route" = 'upload') = ("midtrans_payout_emails"."uploaded_by_staff_user_id" is not null)),
	CONSTRAINT "midtrans_payout_emails_raw_sha256_check" CHECK ("midtrans_payout_emails"."raw_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "midtrans_payout_emails_raw_mime_size_check" CHECK ("midtrans_payout_emails"."raw_mime" is null or octet_length("midtrans_payout_emails"."raw_mime") <= 524288),
	CONSTRAINT "midtrans_payout_emails_raw_purge_check" CHECK (("midtrans_payout_emails"."raw_mime" is null) = ("midtrans_payout_emails"."raw_purged_at" is not null)
        and ("midtrans_payout_emails"."raw_purged_at" is null or "midtrans_payout_emails"."status" in ('rejected', 'duplicate'))),
	CONSTRAINT "midtrans_payout_emails_message_id_check" CHECK ("midtrans_payout_emails"."message_id" is null or char_length("midtrans_payout_emails"."message_id") <= 998),
	CONSTRAINT "midtrans_payout_emails_status_check" CHECK ("midtrans_payout_emails"."status" in ('rejected', 'needs_review', 'pending', 'approved', 'manual', 'voided', 'duplicate')),
	CONSTRAINT "midtrans_payout_emails_authenticated_check" CHECK ("midtrans_payout_emails"."status" = 'rejected'
        or ("midtrans_payout_emails"."email_date" is not null and "midtrans_payout_emails"."dkim_domain" is not null and "midtrans_payout_emails"."dkim_selector" is not null)),
	CONSTRAINT "midtrans_payout_emails_dkim_check" CHECK (("midtrans_payout_emails"."dkim_domain" is null or ("midtrans_payout_emails"."dkim_domain" = lower("midtrans_payout_emails"."dkim_domain") and char_length("midtrans_payout_emails"."dkim_domain") between 1 and 253))
        and ("midtrans_payout_emails"."dkim_selector" is null or (btrim("midtrans_payout_emails"."dkim_selector") <> '' and char_length("midtrans_payout_emails"."dkim_selector") <= 253))),
	CONSTRAINT "midtrans_payout_emails_auth_details_check" CHECK (jsonb_typeof("midtrans_payout_emails"."auth_details") = 'object' and ("midtrans_payout_emails"."auth_details" - array['dkim', 'arc', 'wrapped']::text[]) = '{}'::jsonb),
	CONSTRAINT "midtrans_payout_emails_reject_reason_check" CHECK (("midtrans_payout_emails"."reject_reason" is not null) = ("midtrans_payout_emails"."status" in ('rejected', 'duplicate'))
        and ("midtrans_payout_emails"."reject_reason" is null or "midtrans_payout_emails"."reject_reason" ~ '^[a-z][a-z0-9_]{0,59}$')),
	CONSTRAINT "midtrans_payout_emails_review_reason_check" CHECK ("midtrans_payout_emails"."review_reason" in ('parse_failed') or "midtrans_payout_emails"."review_reason" is null),
	CONSTRAINT "midtrans_payout_emails_parse_problems_check" CHECK (("midtrans_payout_emails"."parse_problems" is not null) = ("midtrans_payout_emails"."review_reason" is not null)
        and ("midtrans_payout_emails"."status" <> 'needs_review' or "midtrans_payout_emails"."review_reason" is not null)
        and ("midtrans_payout_emails"."parse_problems" is null or "midtrans_payout_emails"."status" in ('needs_review', 'manual', 'duplicate'))
        and ("midtrans_payout_emails"."parse_problems" is null
             or (cardinality("midtrans_payout_emails"."parse_problems") between 1 and 50
                 and array_to_string("midtrans_payout_emails"."parse_problems", ',', '') ~ '^[a-z0-9_:]{1,60}(,[a-z0-9_:]{1,60})*$'))),
	CONSTRAINT "midtrans_payout_emails_payout_id_check" CHECK ("midtrans_payout_emails"."payout_id" is null or "midtrans_payout_emails"."payout_id" ~ '^P[0-9]{6,20}$'),
	CONSTRAINT "midtrans_payout_emails_parsed_check" CHECK (num_nonnulls("midtrans_payout_emails"."gross_sen", "midtrans_payout_emails"."mdr_sen", "midtrans_payout_emails"."transaction_fee_sen", "midtrans_payout_emails"."refund_sen", "midtrans_payout_emails"."transfer_fee_sen", "midtrans_payout_emails"."net_sen",
            "midtrans_payout_emails"."dest_bank_name", "midtrans_payout_emails"."dest_account_name", "midtrans_payout_emails"."dest_branch", "midtrans_payout_emails"."dest_account_last4") = 0
        or (num_nulls("midtrans_payout_emails"."gross_sen", "midtrans_payout_emails"."mdr_sen", "midtrans_payout_emails"."transaction_fee_sen", "midtrans_payout_emails"."refund_sen", "midtrans_payout_emails"."transfer_fee_sen", "midtrans_payout_emails"."net_sen",
              "midtrans_payout_emails"."dest_bank_name", "midtrans_payout_emails"."dest_account_name", "midtrans_payout_emails"."dest_branch", "midtrans_payout_emails"."dest_account_last4", "midtrans_payout_emails"."payout_id") = 0
            and "midtrans_payout_emails"."parse_problems" is null
            and "midtrans_payout_emails"."gross_sen" >= 0 and "midtrans_payout_emails"."mdr_sen" >= 0 and "midtrans_payout_emails"."transaction_fee_sen" >= 0 and "midtrans_payout_emails"."refund_sen" >= 0
            and "midtrans_payout_emails"."transfer_fee_sen" >= 0 and "midtrans_payout_emails"."net_sen" > 0
            and btrim("midtrans_payout_emails"."dest_bank_name") <> '' and char_length("midtrans_payout_emails"."dest_bank_name") <= 200
            and btrim("midtrans_payout_emails"."dest_account_name") <> '' and char_length("midtrans_payout_emails"."dest_account_name") <= 200
            and btrim("midtrans_payout_emails"."dest_branch") <> '' and char_length("midtrans_payout_emails"."dest_branch") <= 200
            and "midtrans_payout_emails"."dest_account_last4" ~ '^[0-9]{4}$')),
	CONSTRAINT "midtrans_payout_emails_status_fields_check" CHECK (("midtrans_payout_emails"."status" <> 'rejected' or ("midtrans_payout_emails"."payout_id" is null and "midtrans_payout_emails"."gross_sen" is null and "midtrans_payout_emails"."parse_problems" is null))
        and ("midtrans_payout_emails"."status" not in ('pending', 'approved', 'voided') or "midtrans_payout_emails"."gross_sen" is not null)
        and ("midtrans_payout_emails"."status" <> 'duplicate' or "midtrans_payout_emails"."payout_id" is not null)),
	CONSTRAINT "midtrans_payout_emails_reviewed_check" CHECK ((num_nonnulls("midtrans_payout_emails"."reviewed_by_staff_user_id", "midtrans_payout_emails"."reviewed_at", "midtrans_payout_emails"."review_note") = 0
          or (num_nulls("midtrans_payout_emails"."reviewed_by_staff_user_id", "midtrans_payout_emails"."reviewed_at", "midtrans_payout_emails"."review_note") = 0
              and char_length(btrim("midtrans_payout_emails"."review_note")) between 3 and 500
              and "midtrans_payout_emails"."status" in ('approved', 'voided', 'manual')))
        and ("midtrans_payout_emails"."status" <> 'approved' or "midtrans_payout_emails"."reviewed_by_staff_user_id" is not null)),
	CONSTRAINT "midtrans_payout_emails_remainder_check" CHECK (("midtrans_payout_emails"."remainder_account_code" is null) = ("midtrans_payout_emails"."remainder_amount" is null)
        and ("midtrans_payout_emails"."remainder_amount" is null or ("midtrans_payout_emails"."remainder_amount" > 0 and "midtrans_payout_emails"."status" in ('approved', 'voided')))),
	CONSTRAINT "midtrans_payout_emails_voided_check" CHECK ((num_nonnulls("midtrans_payout_emails"."voided_by_staff_user_id", "midtrans_payout_emails"."voided_at", "midtrans_payout_emails"."void_reason") = 0
          or (num_nulls("midtrans_payout_emails"."voided_by_staff_user_id", "midtrans_payout_emails"."voided_at", "midtrans_payout_emails"."void_reason") = 0
              and char_length(btrim("midtrans_payout_emails"."void_reason")) between 3 and 500
              and "midtrans_payout_emails"."status" in ('voided', 'approved', 'manual')))
        and ("midtrans_payout_emails"."status" <> 'voided' or "midtrans_payout_emails"."voided_by_staff_user_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "midtrans_payout_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"bank_name" text NOT NULL,
	"account_name" text NOT NULL,
	"account_last4" text NOT NULL,
	"updated_by_staff_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "midtrans_payout_settings_single_row_check" CHECK ("midtrans_payout_settings"."id"),
	CONSTRAINT "midtrans_payout_settings_bank_name_check" CHECK (btrim("midtrans_payout_settings"."bank_name") <> '' and char_length("midtrans_payout_settings"."bank_name") <= 200),
	CONSTRAINT "midtrans_payout_settings_account_name_check" CHECK (btrim("midtrans_payout_settings"."account_name") <> '' and char_length("midtrans_payout_settings"."account_name") <= 200),
	CONSTRAINT "midtrans_payout_settings_account_last4_check" CHECK ("midtrans_payout_settings"."account_last4" ~ '^[0-9]{4}$')
);
--> statement-breakpoint
ALTER TABLE "midtrans_payout_coverage" ADD CONSTRAINT "midtrans_payout_coverage_marked_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("marked_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "midtrans_payout_coverage_journals" ADD CONSTRAINT "midtrans_payout_coverage_journals_payout_id_midtrans_payout_coverage_payout_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."midtrans_payout_coverage"("payout_id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "midtrans_payout_coverage_journals" ADD CONSTRAINT "midtrans_payout_coverage_journals_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_uploaded_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("uploaded_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_reviewed_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("reviewed_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_remainder_account_code_accounts_code_fk" FOREIGN KEY ("remainder_account_code") REFERENCES "public"."accounts"("code") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_voided_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("voided_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "midtrans_payout_settings" ADD CONSTRAINT "midtrans_payout_settings_updated_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("updated_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "midtrans_payout_coverage_marked_by_staff_user_id_idx" ON "midtrans_payout_coverage" USING btree ("marked_by_staff_user_id");--> statement-breakpoint
CREATE INDEX "midtrans_payout_coverage_journals_journal_entry_id_idx" ON "midtrans_payout_coverage_journals" USING btree ("journal_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "midtrans_payout_emails_live_payout_id_unique" ON "midtrans_payout_emails" USING btree ("payout_id") WHERE "midtrans_payout_emails"."status" in ('needs_review', 'pending', 'approved', 'manual', 'voided');--> statement-breakpoint
CREATE INDEX "midtrans_payout_emails_status_received_at_idx" ON "midtrans_payout_emails" USING btree ("status","received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "midtrans_payout_emails_payout_id_idx" ON "midtrans_payout_emails" USING btree ("payout_id");--> statement-breakpoint
CREATE INDEX "midtrans_payout_emails_uploaded_by_staff_user_id_idx" ON "midtrans_payout_emails" USING btree ("uploaded_by_staff_user_id");--> statement-breakpoint
CREATE INDEX "midtrans_payout_emails_reviewed_by_staff_user_id_idx" ON "midtrans_payout_emails" USING btree ("reviewed_by_staff_user_id");--> statement-breakpoint
CREATE INDEX "midtrans_payout_emails_voided_by_staff_user_id_idx" ON "midtrans_payout_emails" USING btree ("voided_by_staff_user_id");--> statement-breakpoint
CREATE INDEX "midtrans_payout_emails_remainder_account_code_idx" ON "midtrans_payout_emails" USING btree ("remainder_account_code");--> statement-breakpoint
CREATE INDEX "midtrans_payout_settings_updated_by_staff_user_id_idx" ON "midtrans_payout_settings" USING btree ("updated_by_staff_user_id");--> statement-breakpoint

-- ---- Hand-authored below (docs/plans/midtrans-payout-email.md §5.4, §7; D-28) ------------------------------------
-- Expand-only: four new tables and one new trigger on journal_entries that fires only for source_type
-- 'midtrans_payout', which no deployed release writes yet (rule W12 joins defaultPostingSources in Session 4). The
-- previous release never reads these tables, so a rollback onto this schema is safe.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON "midtrans_payout_settings" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint

-- ---- midtrans_payout_coverage_journals_guard ---------------------------------------------------------------------
-- A coverage link names a manual journal that is not reversed at link time (§7). The journal row is locked FOR
-- SHARE: a reversal whose stamp UPDATE is already under way makes this check wait and then see the stamp; a
-- reversal that starts after the lock waits for this transaction, and the journal may then be reversed while
-- linked (the coverage row still blocks W12; the link is history of what booked the payout).
CREATE OR REPLACE FUNCTION midtrans_payout_coverage_journals_guard()
RETURNS trigger AS $$
DECLARE
  journal record;
BEGIN
  SELECT j.entry_no, j.kind, j.reversed_by_entry_id INTO journal FROM journal_entries j WHERE j.id = NEW.journal_entry_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN NEW; -- left to the FK
  END IF;
  IF journal.kind <> 'manual' THEN
    RAISE EXCEPTION 'midtrans_payout_coverage_journals: payout % can only be linked to a manual journal (% is a % journal)', NEW.payout_id, journal.entry_no, journal.kind
      USING ERRCODE = 'check_violation', CONSTRAINT = 'midtrans_payout_coverage_journals_manual', TABLE = 'midtrans_payout_coverage_journals';
  END IF;
  IF journal.reversed_by_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'midtrans_payout_coverage_journals: payout % cannot be linked to % because it is reversed', NEW.payout_id, journal.entry_no
      USING ERRCODE = 'check_violation', CONSTRAINT = 'midtrans_payout_coverage_journals_manual', TABLE = 'midtrans_payout_coverage_journals';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER midtrans_payout_coverage_journals_guard BEFORE INSERT OR UPDATE ON "midtrans_payout_coverage_journals" FOR EACH ROW
  EXECUTE FUNCTION midtrans_payout_coverage_journals_guard();
--> statement-breakpoint

-- ---- journal_entries_midtrans_payout_guard -----------------------------------------------------------------------
-- The database-level "never posted again" (§7): a W12 system journal for a covered payout id is refused, even if a
-- loader bug skipped check c5. Reversals (kind 'reversal') and manual journals are untouched. It takes the same
-- per-payout advisory lock as the app's ingest/approve/mark-manual/void/runner paths (§7 "Concurrency"; re-entrant
-- when the caller already holds it), so a coverage row written under that lock by a transaction that commits first
-- is seen here (READ COMMITTED: the EXISTS below takes its snapshot after the lock is granted).
CREATE OR REPLACE FUNCTION journal_entries_midtrans_payout_guard()
RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('midtrans_payout:' || NEW.source_id));
  IF EXISTS (SELECT 1 FROM midtrans_payout_coverage c WHERE c.payout_id = NEW.source_id) THEN
    RAISE EXCEPTION 'journal_entries %: Midtrans payout % is covered by a manual journal and is never posted by the posting runner', NEW.entry_no, NEW.source_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_entries_midtrans_payout_covered', TABLE = 'journal_entries';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER journal_entries_midtrans_payout_guard BEFORE INSERT ON "journal_entries" FOR EACH ROW
  WHEN (NEW.source_type = 'midtrans_payout' AND NEW.kind = 'system')
  EXECUTE FUNCTION journal_entries_midtrans_payout_guard();
--> statement-breakpoint

-- ---- seed: P784240377 (§1, §5.4) ---------------------------------------------------------------------------------
-- Already booked by hand in prod over three manual journals. The coverage row is inserted everywhere (it alone
-- blocks posting). Each journal is linked only if a journal with that entry_no exists, is an active (not reversed)
-- manual journal, and its lines are exactly the ones below (account, debit, credit; whole rupiah), so an unrelated
-- JU-202611-0018 on dev/local is never linked. Idempotent: ON CONFLICT DO NOTHING on both inserts.
-- seed:begin
INSERT INTO "midtrans_payout_coverage" ("payout_id", "note")
VALUES ('P784240377', 'Dicatat manual (JU-202611-0018, JU-202611-0019, JU-202612-0001)')
ON CONFLICT ("payout_id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "midtrans_payout_coverage_journals" ("payout_id", "journal_entry_id")
SELECT 'P784240377', j.id
FROM (VALUES
  ('JU-202611-0018', ARRAY['1-1201|229000|0', '1-1301|0|229000']),
  ('JU-202611-0019', ARRAY['6-1203|4440|0', '1-1201|0|4440']),
  ('JU-202612-0001', ARRAY['1-1201|10000|0', '4-1101|0|10000'])
) AS expected(entry_no, lines)
JOIN journal_entries j ON j.entry_no = expected.entry_no
WHERE j.kind = 'manual'
  AND j.reversed_by_entry_id IS NULL
  AND (SELECT array_agg(l.account_code || '|' || l.debit || '|' || l.credit ORDER BY l.account_code || '|' || l.debit || '|' || l.credit)
       FROM journal_lines l WHERE l.entry_id = j.id)
      = (SELECT array_agg(line ORDER BY line) FROM unnest(expected.lines) AS line)
ON CONFLICT ("payout_id", "journal_entry_id") DO NOTHING;
-- seed:end
