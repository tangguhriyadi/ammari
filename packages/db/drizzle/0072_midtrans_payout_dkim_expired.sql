ALTER TABLE "midtrans_payout_emails" DROP CONSTRAINT "midtrans_payout_emails_review_reason_check";--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" DROP CONSTRAINT "midtrans_payout_emails_parse_problems_check";--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD COLUMN "dkim_expired" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_dkim_expired_check" CHECK ((not "midtrans_payout_emails"."dkim_expired" or "midtrans_payout_emails"."status" not in ('rejected', 'pending'))
        and ("midtrans_payout_emails"."review_reason" is distinct from 'dkim_expired' or ("midtrans_payout_emails"."dkim_expired" and "midtrans_payout_emails"."gross_sen" is not null)));--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_review_reason_check" CHECK ("midtrans_payout_emails"."review_reason" in ('parse_failed', 'dkim_expired') or "midtrans_payout_emails"."review_reason" is null);--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_parse_problems_check" CHECK (("midtrans_payout_emails"."parse_problems" is not null) = ("midtrans_payout_emails"."review_reason" is not distinct from 'parse_failed')
        and ("midtrans_payout_emails"."status" <> 'needs_review' or "midtrans_payout_emails"."review_reason" is not null)
        and ("midtrans_payout_emails"."parse_problems" is null or "midtrans_payout_emails"."status" in ('needs_review', 'manual', 'duplicate'))
        and ("midtrans_payout_emails"."parse_problems" is null
             or (cardinality("midtrans_payout_emails"."parse_problems") between 1 and 50
                 and array_to_string("midtrans_payout_emails"."parse_problems", ',', '') ~ '^[a-z0-9_:]{1,60}(,[a-z0-9_:]{1,60})*$')));