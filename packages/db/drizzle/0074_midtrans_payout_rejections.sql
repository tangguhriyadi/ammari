CREATE TABLE "midtrans_payout_rejections" (
	"payout_id" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"rejected_by_staff_user_id" uuid,
	"rejected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "midtrans_payout_rejections_payout_id_check" CHECK ("midtrans_payout_rejections"."payout_id" ~ '^P[0-9]{6,20}$'),
	CONSTRAINT "midtrans_payout_rejections_reason_check" CHECK (char_length(btrim("midtrans_payout_rejections"."reason")) between 3 and 500)
);
--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" DROP CONSTRAINT "midtrans_payout_emails_dkim_expired_check";--> statement-breakpoint
ALTER TABLE "midtrans_payout_rejections" ADD CONSTRAINT "midtrans_payout_rejections_rejected_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("rejected_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "midtrans_payout_rejections_rejected_by_staff_user_id_idx" ON "midtrans_payout_rejections" USING btree ("rejected_by_staff_user_id");--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_dkim_expired_check" CHECK ((not "midtrans_payout_emails"."dkim_expired" or "midtrans_payout_emails"."status" <> 'pending')
        and (not "midtrans_payout_emails"."dkim_expired" or "midtrans_payout_emails"."status" <> 'rejected' or "midtrans_payout_emails"."reject_reason" = 'owner_rejected')
        and ("midtrans_payout_emails"."review_reason" is distinct from 'dkim_expired' or ("midtrans_payout_emails"."dkim_expired" and "midtrans_payout_emails"."gross_sen" is not null)));--> statement-breakpoint

-- ---- Hand-authored below (docs/plans/midtrans-payout-email.md §8 "Tolak", D-28 note of 6 Dec 2026) -----------------
-- Owner decision: "Tolak" rejects the PAYOUT ID, not one copy. While a midtrans_payout_rejections row exists, ingest
-- stores every copy as `duplicate` / owner_rejected and W12 never posts it, until "Batalkan tolakan" deletes the row.
--
-- Expand-only, safe for a rollback onto this schema:
--   - a new table the previous release never reads or writes;
--   - midtrans_payout_emails_dkim_expired_check is only WIDENED (it now also admits a `rejected` row with
--     reject_reason owner_rejected), so every row the previous release writes still passes;
--   - journal_entries_midtrans_payout_guard (0071) gains one more refusal: a W12 system journal for a rejected payout
--     id. The previous release never writes a rejection row, so for it the function behaves as before, except that a
--     payout rejected under this release stays unpostable after a rollback (fail closed: a posting_failed issue).

-- ---- journal_entries_midtrans_payout_guard: covered OR rejected → refused ---------------------------------------
-- Same per-payout advisory lock as before (ingest, the admin actions and the runner take it first), so a rejection
-- committed under that lock is always seen here.
CREATE OR REPLACE FUNCTION journal_entries_midtrans_payout_guard()
RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('midtrans_payout:' || NEW.source_id));
  IF EXISTS (SELECT 1 FROM midtrans_payout_coverage c WHERE c.payout_id = NEW.source_id) THEN
    RAISE EXCEPTION 'journal_entries %: Midtrans payout % is covered by a manual journal and is never posted by the posting runner', NEW.entry_no, NEW.source_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_entries_midtrans_payout_covered', TABLE = 'journal_entries';
  END IF;
  IF EXISTS (SELECT 1 FROM midtrans_payout_rejections r WHERE r.payout_id = NEW.source_id) THEN
    RAISE EXCEPTION 'journal_entries %: Midtrans payout % was rejected by the owner and is never posted until the rejection is lifted', NEW.entry_no, NEW.source_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_entries_midtrans_payout_rejected', TABLE = 'journal_entries';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- ---- backfill: payouts rejected before this migration ------------------------------------------------------------
-- Until now "Tolak" turned one row into `duplicate` / owner_rejected and freed the payout id. A payout with such a row
-- and no live row is rejected under the new rule too; one that already has a live row again (a later copy arrived)
-- is left alone. Reason, actor and time come from the newest "reject" audit row (written for every rejection), with
-- a fixed text when that reason is missing or out of range. Idempotent: ON CONFLICT DO NOTHING.
INSERT INTO "midtrans_payout_rejections" ("payout_id", "reason", "rejected_by_staff_user_id", "rejected_at")
SELECT DISTINCT ON (e.payout_id)
  e.payout_id,
  CASE WHEN char_length(btrim(coalesce(a.after ->> 'reason', ''))) BETWEEN 3 AND 500 THEN btrim(a.after ->> 'reason') ELSE 'Ditolak sebelum migrasi 0074' END,
  a.actor_staff_user_id,
  coalesce(a.created_at, e.received_at)
FROM midtrans_payout_emails e
LEFT JOIN LATERAL (
  SELECT l.after, l.actor_staff_user_id, l.created_at
  FROM audit_log l
  WHERE l.entity_type = 'midtrans_payout' AND l.action = 'reject' AND l.entity_id = e.payout_id
  ORDER BY l.created_at DESC
  LIMIT 1
) a ON true
WHERE e.status = 'duplicate' AND e.reject_reason = 'owner_rejected' AND e.payout_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM midtrans_payout_emails live
    WHERE live.payout_id = e.payout_id AND live.status IN ('needs_review', 'pending', 'approved', 'manual', 'voided')
  )
ORDER BY e.payout_id, a.created_at DESC NULLS LAST
ON CONFLICT ("payout_id") DO NOTHING;
