-- 0075: the real Midtrans "Payout Request" email (live test 6 Dec 2026, P784240377) shows "Branch Name" with an EMPTY
-- value. The parser now stores that as NULL, so a parsed row may hold dest_branch NULL (never blank, never set
-- without the rest of the parsed group). Looser than 0071's check: every row valid before stays valid, and the
-- previous release never writes NULL there, so it runs unchanged against this schema (expand-only, rollback-safe).
ALTER TABLE "midtrans_payout_emails" DROP CONSTRAINT "midtrans_payout_emails_parsed_check";--> statement-breakpoint
ALTER TABLE "midtrans_payout_emails" ADD CONSTRAINT "midtrans_payout_emails_parsed_check" CHECK ((num_nonnulls("midtrans_payout_emails"."gross_sen", "midtrans_payout_emails"."mdr_sen", "midtrans_payout_emails"."transaction_fee_sen", "midtrans_payout_emails"."refund_sen", "midtrans_payout_emails"."transfer_fee_sen", "midtrans_payout_emails"."net_sen",
            "midtrans_payout_emails"."dest_bank_name", "midtrans_payout_emails"."dest_account_name", "midtrans_payout_emails"."dest_branch", "midtrans_payout_emails"."dest_account_last4") = 0)
        or (num_nulls("midtrans_payout_emails"."gross_sen", "midtrans_payout_emails"."mdr_sen", "midtrans_payout_emails"."transaction_fee_sen", "midtrans_payout_emails"."refund_sen", "midtrans_payout_emails"."transfer_fee_sen", "midtrans_payout_emails"."net_sen",
              "midtrans_payout_emails"."dest_bank_name", "midtrans_payout_emails"."dest_account_name", "midtrans_payout_emails"."dest_account_last4", "midtrans_payout_emails"."payout_id") = 0
            and "midtrans_payout_emails"."parse_problems" is null
            and "midtrans_payout_emails"."gross_sen" >= 0 and "midtrans_payout_emails"."mdr_sen" >= 0 and "midtrans_payout_emails"."transaction_fee_sen" >= 0 and "midtrans_payout_emails"."refund_sen" >= 0
            and "midtrans_payout_emails"."transfer_fee_sen" >= 0 and "midtrans_payout_emails"."net_sen" > 0
            and btrim("midtrans_payout_emails"."dest_bank_name") <> '' and char_length("midtrans_payout_emails"."dest_bank_name") <= 200
            and btrim("midtrans_payout_emails"."dest_account_name") <> '' and char_length("midtrans_payout_emails"."dest_account_name") <= 200
            and ("midtrans_payout_emails"."dest_branch" is null or (btrim("midtrans_payout_emails"."dest_branch") <> '' and char_length("midtrans_payout_emails"."dest_branch") <= 200))
            and "midtrans_payout_emails"."dest_account_last4" ~ '^[0-9]{4}$'));