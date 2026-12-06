import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { accounts, journalEntries } from "./accounting";
import { checkIn } from "./columns";
import { staffUsers } from "./rbac";
import { bytea } from "./tiktok";

// ---------- Midtrans payouts from the "Payout Request" email — migration 0071 ----------
// docs/plans/midtrans-payout-email.md §5.4, §7 (D-28). New tables only (expand-only): the previous release
// never reads them. Hand-authored in 0071 (drizzle-kit emits no triggers):
//   midtrans_payout_coverage_journals_guard  a coverage link names only a manual journal that is not reversed
//                                            at link time (the journal row is locked FOR SHARE meanwhile);
//   journal_entries_midtrans_payout_guard    BEFORE INSERT on journal_entries: a system journal with
//                                            source_type 'midtrans_payout' is refused when its source_id (the
//                                            payout id) has a coverage row ("booked by hand; W12 never posts
//                                            it"), whatever the loader decided;
//   set_updated_at on midtrans_payout_settings;
//   the seed of P784240377's coverage, linked to its three manual journals only on an exact line match.

/** The posting source type of rule W12 (journal_entries.source_type), matched by the 0071 guard trigger. */
export const MIDTRANS_PAYOUT_SOURCE_TYPE = "midtrans_payout";

/** 512 KiB: the Worker, the endpoint, the upload and the raw_mime CHECK share this cap (plan §9.4). */
export const MIDTRANS_PAYOUT_RAW_MAX_BYTES = 524_288;

export const MIDTRANS_PAYOUT_INGEST_ROUTES = ["email_worker", "upload"] as const;
export type MidtransPayoutIngestRoute = (typeof MIDTRANS_PAYOUT_INGEST_ROUTES)[number];

export const MIDTRANS_PAYOUT_EMAIL_STATUSES = ["rejected", "needs_review", "pending", "approved", "manual", "voided", "duplicate"] as const;
export type MidtransPayoutEmailStatus = (typeof MIDTRANS_PAYOUT_EMAIL_STATUSES)[number];

/** The statuses that hold a payout id: at most one such row per payout (partial unique index). A later
 * email with the same payout id is stored as `duplicate`. */
export const MIDTRANS_PAYOUT_LIVE_STATUSES = ["needs_review", "pending", "approved", "manual", "voided"] as const satisfies readonly MidtransPayoutEmailStatus[];

/** Why a row is `needs_review`: its parse failed (§5.2; `parse_problems` lists the codes), or its Midtrans
 * signature is past its x= expiry but re-verified as of its t= (§4.3, migration 0072; `dkim_expired` is set). */
export const MIDTRANS_PAYOUT_REVIEW_REASONS = ["parse_failed", "dkim_expired"] as const;
export type MidtransPayoutReviewReason = (typeof MIDTRANS_PAYOUT_REVIEW_REASONS)[number];

/** The only top-level keys `auth_details` may carry (plan §7, §9.2): DKIM results per signature, the ARC
 * result (diagnosis only, never trusted), and whether the message was a forward-as-attachment. */
export const MIDTRANS_PAYOUT_AUTH_DETAIL_KEYS = ["dkim", "arc", "wrapped"] as const;

export const MIDTRANS_PAYOUT_ID_PATTERN = "^P[0-9]{6,20}$";
export const MIDTRANS_PAYOUT_NOTE_MIN = 3;
export const MIDTRANS_PAYOUT_NOTE_MAX = 500;

const PAYOUT_ID_SQL = sql.raw(`'${MIDTRANS_PAYOUT_ID_PATTERN}'`);
const LIVE_STATUSES_SQL = sql.raw(MIDTRANS_PAYOUT_LIVE_STATUSES.map((status) => `'${status}'`).join(", "));
const AUTH_DETAIL_KEYS_SQL = sql.raw(MIDTRANS_PAYOUT_AUTH_DETAIL_KEYS.map((key) => `'${key}'`).join(", "));

export const midtransPayoutEmails = pgTable(
  "midtrans_payout_emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    receivedAt: timestamp("received_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    ingestRoute: text("ingest_route").$type<MidtransPayoutIngestRoute>().notNull(),
    // Set iff the owner uploaded the .eml ("Unggah email (.eml)").
    uploadedByStaffUserId: uuid("uploaded_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    // SHA-256 (hex) of the message used (§4.2: the top-level message, or the attached original). Unique:
    // the same email arriving twice is answered "duplicate" without a new row.
    rawSha256: text("raw_sha256").notNull().unique(),
    // The email as received (bukti for the journal). Nulled only by retention, for rejected/duplicate rows.
    rawMime: bytea("raw_mime"),
    rawPurgedAt: timestamp("raw_purged_at", { withTimezone: true, mode: "date" }),
    messageId: text("message_id"),
    // Set once authenticated (every status but `rejected`).
    emailDate: timestamp("email_date", { withTimezone: true, mode: "date" }),
    // Of the passing Midtrans signature.
    dkimDomain: text("dkim_domain"),
    dkimSelector: text("dkim_selector"),
    // §4.3 (0072): that signature was past its x= expiry and was accepted only by re-verifying it as of its t=.
    // Such a row is never posted without the owner's "Bukukan setelah dicek": it is never `pending`.
    dkimExpired: boolean("dkim_expired").notNull().default(false),
    authDetails: jsonb("auth_details").notNull().default(sql`'{}'::jsonb`),
    status: text("status").$type<MidtransPayoutEmailStatus>().notNull(),
    // Code only: dkim_missing, dkim_wrong_domain, payout_conflict, ...
    rejectReason: text("reject_reason"),
    reviewReason: text("review_reason").$type<MidtransPayoutReviewReason>(),
    // Codes only (missing:transfer_fee, bad_amount:mdr), never a value.
    parseProblems: text("parse_problems").array(),
    payoutId: text("payout_id"),
    // The six summary lines in sen (×100), deductions as non-negative magnitudes (§5.1).
    grossSen: bigint("gross_sen", { mode: "number" }),
    mdrSen: bigint("mdr_sen", { mode: "number" }),
    transactionFeeSen: bigint("transaction_fee_sen", { mode: "number" }),
    refundSen: bigint("refund_sen", { mode: "number" }),
    transferFeeSen: bigint("transfer_fee_sen", { mode: "number" }),
    netSen: bigint("net_sen", { mode: "number" }),
    destBankName: text("dest_bank_name"),
    destAccountName: text("dest_account_name"),
    destBranch: text("dest_branch"),
    // Only the last 4 digits; the masked string and the full number are never stored.
    destAccountLast4: text("dest_account_last4"),
    // "Bukukan setelah dicek".
    reviewedByStaffUserId: uuid("reviewed_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    reviewNote: text("review_note"),
    // The owner-chosen account for gross above the open 1-1301 (c6). Set by approval; kept on a void (the journal
    // it shaped is reversed) and overwritten by a re-approval.
    remainderAccountCode: text("remainder_account_code").references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // Whole rupiah (a journal amount), unlike the *_sen columns above.
    remainderAmount: bigint("remainder_amount", { mode: "number" }),
    // "Batalkan pembukuan".
    voidedByStaffUserId: uuid("voided_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "date" }),
    voidReason: text("void_reason"),
  },
  (table) => [
    // One live row per payout id; later emails for it are `duplicate`.
    uniqueIndex("midtrans_payout_emails_live_payout_id_unique")
      .on(table.payoutId)
      .where(sql`${table.status} in (${LIVE_STATUSES_SQL})`),
    index("midtrans_payout_emails_status_received_at_idx").on(table.status, table.receivedAt.desc()),
    index("midtrans_payout_emails_payout_id_idx").on(table.payoutId),
    index("midtrans_payout_emails_uploaded_by_staff_user_id_idx").on(table.uploadedByStaffUserId),
    index("midtrans_payout_emails_reviewed_by_staff_user_id_idx").on(table.reviewedByStaffUserId),
    index("midtrans_payout_emails_voided_by_staff_user_id_idx").on(table.voidedByStaffUserId),
    index("midtrans_payout_emails_remainder_account_code_idx").on(table.remainderAccountCode),
    check("midtrans_payout_emails_ingest_route_check", checkIn(table.ingestRoute, MIDTRANS_PAYOUT_INGEST_ROUTES)),
    check("midtrans_payout_emails_uploaded_by_check", sql`(${table.ingestRoute} = 'upload') = (${table.uploadedByStaffUserId} is not null)`),
    check("midtrans_payout_emails_raw_sha256_check", sql`${table.rawSha256} ~ '^[0-9a-f]{64}$'`),
    check("midtrans_payout_emails_raw_mime_size_check", sql`${table.rawMime} is null or octet_length(${table.rawMime}) <= ${sql.raw(String(MIDTRANS_PAYOUT_RAW_MAX_BYTES))}`),
    // Raw MIME is present until retention nulls it, and only rejected/duplicate rows are ever purged (§9.3).
    check(
      "midtrans_payout_emails_raw_purge_check",
      sql`(${table.rawMime} is null) = (${table.rawPurgedAt} is not null)
        and (${table.rawPurgedAt} is null or ${table.status} in ('rejected', 'duplicate'))`,
    ),
    check("midtrans_payout_emails_message_id_check", sql`${table.messageId} is null or char_length(${table.messageId}) <= 998`),
    check("midtrans_payout_emails_status_check", checkIn(table.status, MIDTRANS_PAYOUT_EMAIL_STATUSES)),
    // Every status but `rejected` passed authentication: its date and passing signature are known.
    check(
      "midtrans_payout_emails_authenticated_check",
      sql`${table.status} = 'rejected'
        or (${table.emailDate} is not null and ${table.dkimDomain} is not null and ${table.dkimSelector} is not null)`,
    ),
    check(
      "midtrans_payout_emails_dkim_check",
      sql`(${table.dkimDomain} is null or (${table.dkimDomain} = lower(${table.dkimDomain}) and char_length(${table.dkimDomain}) between 1 and 253))
        and (${table.dkimSelector} is null or (btrim(${table.dkimSelector}) <> '' and char_length(${table.dkimSelector}) <= 253))`,
    ),
    check(
      "midtrans_payout_emails_auth_details_check",
      sql`jsonb_typeof(${table.authDetails}) = 'object' and (${table.authDetails} - array[${AUTH_DETAIL_KEYS_SQL}]::text[]) = '{}'::jsonb`,
    ),
    check(
      "midtrans_payout_emails_reject_reason_check",
      sql`(${table.rejectReason} is not null) = (${table.status} in ('rejected', 'duplicate'))
        and (${table.rejectReason} is null or ${table.rejectReason} ~ '^[a-z][a-z0-9_]{0,59}$')`,
    ),
    // A failed parse: the reason, the problem codes, and no parsed numbers (§5.2). Such a row is
    // `needs_review` until marked manual (or a later copy of it is `duplicate`).
    check(
      "midtrans_payout_emails_review_reason_check",
      sql`${checkIn(table.reviewReason, MIDTRANS_PAYOUT_REVIEW_REASONS)} or ${table.reviewReason} is null`,
    ),
    check(
      "midtrans_payout_emails_parse_problems_check",
      sql`(${table.parseProblems} is not null) = (${table.reviewReason} is not distinct from 'parse_failed')
        and (${table.status} <> 'needs_review' or ${table.reviewReason} is not null)
        and (${table.parseProblems} is null or ${table.status} in ('needs_review', 'manual', 'duplicate'))
        and (${table.parseProblems} is null
             or (cardinality(${table.parseProblems}) between 1 and 50
                 and array_to_string(${table.parseProblems}, ',', '') ~ '^[a-z0-9_:]{1,60}(,[a-z0-9_:]{1,60})*$'))`,
    ),
    // §4.3 (0072): an expired-signature row is authenticated and never `pending`, so W12 only ever sees it as
    // `approved` (or `voided`) after the owner's review. review_reason `dkim_expired` implies it. 0074: it may be
    // `rejected` only through the owner's "Tolak" (reject_reason owner_rejected), for a row without a payout id,
    // which cannot be `duplicate`; ingest still never stores it as `rejected`.
    check(
      "midtrans_payout_emails_dkim_expired_check",
      sql`(not ${table.dkimExpired} or ${table.status} <> 'pending')
        and (not ${table.dkimExpired} or ${table.status} <> 'rejected' or ${table.rejectReason} = 'owner_rejected')
        and (${table.reviewReason} is distinct from 'dkim_expired' or (${table.dkimExpired} and ${table.grossSen} is not null))`,
    ),
    check("midtrans_payout_emails_payout_id_check", sql`${table.payoutId} is null or ${table.payoutId} ~ ${PAYOUT_ID_SQL}`),
    // The parsed group (six amounts and the destination) is all set or all null; never alongside parse problems.
    // 0075: dest_branch may be NULL in a parsed row (the real email's "Branch Name" is present but empty), never
    // set without the rest of the group, and never blank.
    check(
      "midtrans_payout_emails_parsed_check",
      sql`(num_nonnulls(${table.grossSen}, ${table.mdrSen}, ${table.transactionFeeSen}, ${table.refundSen}, ${table.transferFeeSen}, ${table.netSen},
            ${table.destBankName}, ${table.destAccountName}, ${table.destBranch}, ${table.destAccountLast4}) = 0)
        or (num_nulls(${table.grossSen}, ${table.mdrSen}, ${table.transactionFeeSen}, ${table.refundSen}, ${table.transferFeeSen}, ${table.netSen},
              ${table.destBankName}, ${table.destAccountName}, ${table.destAccountLast4}, ${table.payoutId}) = 0
            and ${table.parseProblems} is null
            and ${table.grossSen} >= 0 and ${table.mdrSen} >= 0 and ${table.transactionFeeSen} >= 0 and ${table.refundSen} >= 0
            and ${table.transferFeeSen} >= 0 and ${table.netSen} > 0
            and btrim(${table.destBankName}) <> '' and char_length(${table.destBankName}) <= 200
            and btrim(${table.destAccountName}) <> '' and char_length(${table.destAccountName}) <= 200
            and (${table.destBranch} is null or (btrim(${table.destBranch}) <> '' and char_length(${table.destBranch}) <= 200))
            and ${table.destAccountLast4} ~ '^[0-9]{4}$')`,
    ),
    // rejected: nothing parsed (§4.2). pending/approved/voided: parsed. duplicate: carries the payout id.
    check(
      "midtrans_payout_emails_status_fields_check",
      sql`(${table.status} <> 'rejected' or (${table.payoutId} is null and ${table.grossSen} is null and ${table.parseProblems} is null))
        and (${table.status} not in ('pending', 'approved', 'voided') or ${table.grossSen} is not null)
        and (${table.status} <> 'duplicate' or ${table.payoutId} is not null)`,
    ),
    check(
      "midtrans_payout_emails_reviewed_check",
      sql`(num_nonnulls(${table.reviewedByStaffUserId}, ${table.reviewedAt}, ${table.reviewNote}) = 0
          or (num_nulls(${table.reviewedByStaffUserId}, ${table.reviewedAt}, ${table.reviewNote}) = 0
              and char_length(btrim(${table.reviewNote})) between ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MIN))} and ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MAX))}
              and ${table.status} in ('approved', 'voided', 'manual')))
        and (${table.status} <> 'approved' or ${table.reviewedByStaffUserId} is not null)`,
    ),
    check(
      "midtrans_payout_emails_remainder_check",
      sql`(${table.remainderAccountCode} is null) = (${table.remainderAmount} is null)
        and (${table.remainderAmount} is null or (${table.remainderAmount} > 0 and ${table.status} in ('approved', 'voided')))`,
    ),
    check(
      "midtrans_payout_emails_voided_check",
      sql`(num_nonnulls(${table.voidedByStaffUserId}, ${table.voidedAt}, ${table.voidReason}) = 0
          or (num_nulls(${table.voidedByStaffUserId}, ${table.voidedAt}, ${table.voidReason}) = 0
              and char_length(btrim(${table.voidReason})) between ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MIN))} and ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MAX))}
              and ${table.status} in ('voided', 'approved', 'manual')))
        and (${table.status} <> 'voided' or ${table.voidedByStaffUserId} is not null)`,
    ),
  ],
);

/** Bank Ammari as it appears in a payout email's Destination Account block (check c4). One row, typed
 * by the owner on the admin page; never seeded (personal data, differs per environment). */
export const midtransPayoutSettings = pgTable(
  "midtrans_payout_settings",
  {
    id: boolean("id").primaryKey().default(true),
    bankName: text("bank_name").notNull(),
    accountName: text("account_name").notNull(),
    accountLast4: text("account_last4").notNull(),
    updatedByStaffUserId: uuid("updated_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("midtrans_payout_settings_updated_by_staff_user_id_idx").on(table.updatedByStaffUserId),
    check("midtrans_payout_settings_single_row_check", sql`${table.id}`),
    check("midtrans_payout_settings_bank_name_check", sql`btrim(${table.bankName}) <> '' and char_length(${table.bankName}) <= 200`),
    check("midtrans_payout_settings_account_name_check", sql`btrim(${table.accountName}) <> '' and char_length(${table.accountName}) <= 200`),
    check("midtrans_payout_settings_account_last4_check", sql`${table.accountLast4} ~ '^[0-9]{4}$'`),
  ],
);

/** "Booked by hand; W12 never posts it" (§5.4). May exist before any email for the payout arrives. The
 * 0071 guard trigger on journal_entries reads it. */
export const midtransPayoutCoverage = pgTable(
  "midtrans_payout_coverage",
  {
    payoutId: text("payout_id").primaryKey(),
    note: text("note").notNull(),
    // NULL for the migration's own seed (P784240377).
    markedByStaffUserId: uuid("marked_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    markedAt: timestamp("marked_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("midtrans_payout_coverage_marked_by_staff_user_id_idx").on(table.markedByStaffUserId),
    check("midtrans_payout_coverage_payout_id_check", sql`${table.payoutId} ~ ${PAYOUT_ID_SQL}`),
    check(
      "midtrans_payout_coverage_note_check",
      sql`char_length(btrim(${table.note})) between ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MIN))} and ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MAX))}`,
    ),
  ],
);

/** The manual journals that booked a covered payout. The 0071 trigger admits only a manual journal that is
 * not reversed at link time. */
export const midtransPayoutCoverageJournals = pgTable(
  "midtrans_payout_coverage_journals",
  {
    payoutId: text("payout_id")
      .notNull()
      .references(() => midtransPayoutCoverage.payoutId, { onDelete: "restrict", onUpdate: "restrict" }),
    journalEntryId: uuid("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict", onUpdate: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.payoutId, table.journalEntryId], name: "midtrans_payout_coverage_journals_pkey" }),
    index("midtrans_payout_coverage_journals_journal_entry_id_idx").on(table.journalEntryId),
  ],
);

/** The owner's "Tolak" of a payout id (migration 0074; owner decision 6 Dec 2026): the rejection applies to the
 * PAYOUT ID, not to one copy. While a row exists, every email for the payout is stored as `duplicate` with
 * reject_reason `owner_rejected` and never posts; W12's eligibility refuses it, and 0074's version of the
 * journal_entries guard refuses a W12 journal for it in the database. "Batalkan tolakan" deletes the row (audited). */
export const midtransPayoutRejections = pgTable(
  "midtrans_payout_rejections",
  {
    payoutId: text("payout_id").primaryKey(),
    reason: text("reason").notNull(),
    // NULL only for rows 0074 backfilled from earlier rejections (their actor is in audit_log).
    rejectedByStaffUserId: uuid("rejected_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("midtrans_payout_rejections_rejected_by_staff_user_id_idx").on(table.rejectedByStaffUserId),
    check("midtrans_payout_rejections_payout_id_check", sql`${table.payoutId} ~ ${PAYOUT_ID_SQL}`),
    check(
      "midtrans_payout_rejections_reason_check",
      sql`char_length(btrim(${table.reason})) between ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MIN))} and ${sql.raw(String(MIDTRANS_PAYOUT_NOTE_MAX))}`,
    ),
  ],
);
