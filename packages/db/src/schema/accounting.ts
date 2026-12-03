import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { suppliers } from "./catalog";
import { checkIn, citext, createdAtOnly, timestamps } from "./columns";
import {
  ACCOUNT_CODE_CLASS_TYPES,
  ACCOUNT_NORMAL_BALANCES,
  ACCOUNT_TYPES,
  CASH_BANK_ACCOUNT_CODE_PATTERN,
  ACCOUNTING_BOOKS_FLOOR,
  ACCOUNTING_BOOKS_START,
  CASH_FLOW_GROUPS,
  FISCAL_PERIOD_STATUSES,
  JOURNAL_ENTRY_KINDS,
  MANUAL_ORDER_PAYMENT_METHODS,
  POSTING_RUN_STATUSES,
  POSTING_RUN_TRIGGERS,
  RECEIVED_INTO_DESTINATIONS,
  TAXPAYER_TYPES,
  type AccountNormalBalance,
  type AccountType,
  type CashFlowGroup,
  type ChannelId,
  type FiscalPeriodStatus,
  type JournalEntryKind,
  type ManualOrderPaymentMethod,
  type PrivateFilePurpose,
  type PostingRunStatus,
  type PostingRunTrigger,
  type ReceivedIntoDestination,
  type TaxpayerType,
} from "./constants";
import { channels, orders } from "./orders";
import { staffUsers } from "./rbac";
import { privateFiles } from "./supplier-payments";

// ---------- Akuntansi: buku besar berpasangan, migration 0049 ----------
// docs/plans/accounting.md §2.1, Session 1. A derived ledger: a posting service (packages/
// accounting) reads existing source records and writes journals into these tables only; no
// existing write path calls it. Hand-authored in 0049 (drizzle-kit emits no triggers):
//   - accounts: code, type, normal_balance, is_system and system_key are immutable; is_header
//     cannot be switched on once lines use the account; a system account or one any line uses is
//     never deleted;
//   - account_mappings: the target must be an active, postable (non-header) account;
//   - journal_entries / journal_lines: append-only (the one exception: the one-time
//     reversed_by_entry_id stamp, pointing at the entry's own reversal); a line goes only to an
//     active, postable account, in the transaction that created its entry; every entry balances
//     with at least two lines (deferred constraint triggers, checked at commit); nothing is
//     inserted into a closed month (shared/exclusive advisory lock per month, so a concurrent
//     close and post serialise); purchase-side journals never touch an expense-like account
//     (PURCHASE_SIDE_JOURNAL_SOURCES, D-14);
//   - fiscal_periods: closing takes the month's exclusive lock;
//   - set_updated_at on accounts, account_mappings, fiscal_periods, tax_settings.

/** Postgres CHECK regex for an account code: "1-1501". */
const ACCOUNT_CODE_PATTERN = "^[1-9]-[0-9]{4}$";

/** accounts_code_type_check (0051): the code's leading digit fixes the type (ACCOUNT_CODE_CLASS_TYPES). */
const ACCOUNT_CODE_TYPE_SQL = Object.entries(ACCOUNT_CODE_CLASS_TYPES)
  .map(([digit, types]) => `(left(code, 1) = '${digit}' and type in (${types.map((type) => `'${type}'`).join(", ")}))`)
  .join(" or ");

export const accounts = pgTable(
  "accounts",
  {
    code: text("code").primaryKey(),
    // Indonesian display name. citext UNIQUE so two accounts can't differ only by case.
    name: citext("name").notNull().unique(),
    type: text("type").$type<AccountType>().notNull(),
    normalBalance: text("normal_balance").$type<AccountNormalBalance>().notNull(),
    parentCode: text("parent_code").references((): AnyPgColumn => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // A grouping row (1-1000 Aset lancar): never receives a journal line.
    isHeader: boolean("is_header").notNull().default(false),
    // Locked in plan §3: referenced by a posting rule through system_key.
    isSystem: boolean("is_system").notNull().default(false),
    systemKey: text("system_key").unique(),
    isActive: boolean("is_active").notNull().default(true),
    cashFlowGroup: text("cash_flow_group").$type<CashFlowGroup>().notNull().default("none"),
    // Cash/bank accounts only (D-17): shown in the Kas & Bank list.
    bankName: text("bank_name"),
    accountNoLast4: text("account_no_last4"),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    index("accounts_parent_code_idx").on(table.parentCode),
    check("accounts_code_check", sql`${table.code} ~ ${sql.raw(`'${ACCOUNT_CODE_PATTERN}'`)}`),
    check("accounts_name_check", sql`btrim(${table.name}::text) <> '' and char_length(${table.name}::text) <= 80`),
    check("accounts_type_check", checkIn(table.type, ACCOUNT_TYPES)),
    check("accounts_normal_balance_check", checkIn(table.normalBalance, ACCOUNT_NORMAL_BALANCES)),
    check("accounts_cash_flow_group_check", checkIn(table.cashFlowGroup, CASH_FLOW_GROUPS)),
    check("accounts_parent_not_self_check", sql`${table.parentCode} is null or ${table.parentCode} <> ${table.code}`),
    // A system account is a posting target: postable, active, and carries its key.
    check("accounts_system_key_check", sql`(${table.systemKey} is not null) = ${table.isSystem}`),
    check("accounts_system_key_format_check", sql`${table.systemKey} is null or ${table.systemKey} ~ '^[a-z][a-z0-9_]*(\\.[a-z0-9_]+)+$'`),
    check("accounts_system_postable_check", sql`not (${table.isSystem} and ${table.isHeader})`),
    check("accounts_system_active_check", sql`${table.isActive} or not ${table.isSystem}`),
    check("accounts_bank_name_check", sql`${table.bankName} is null or (btrim(${table.bankName}) <> '' and char_length(${table.bankName}) <= 60)`),
    check("accounts_account_no_last4_check", sql`${table.accountNoLast4} is null or ${table.accountNoLast4} ~ '^[0-9]{4}$'`),
    // Session 3 (plan §8.1): the leading digit is the class (1 asset ... 9 tax), and only a postable
    // Kas & Bank account (1-11xx, 1-12xx, D-17) carries bank fields.
    check("accounts_code_type_check", sql.raw(ACCOUNT_CODE_TYPE_SQL)),
    check(
      "accounts_bank_fields_cash_bank_check",
      sql`(${table.bankName} is null and ${table.accountNoLast4} is null)
        or (${table.code} ~ ${sql.raw(`'${CASH_BANK_ACCOUNT_CODE_PATTERN}'`)} and not ${table.isHeader})`,
    ),
  ],
);

export const accountMappings = pgTable(
  "account_mappings",
  {
    // "cash.method.transfer", "revenue.channel.shopee", "expense.category.salary",
    // "expense.item.<uuid>". A missing key is a posting issue, never a guess.
    mappingKey: text("mapping_key").primaryKey(),
    accountCode: text("account_code")
      .notNull()
      .references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    ...timestamps(),
  },
  (table) => [
    index("account_mappings_account_code_idx").on(table.accountCode),
    check("account_mappings_key_check", sql`${table.mappingKey} ~ '^[a-z][a-z0-9_]*(\\.[a-z0-9_-]+)+$' and char_length(${table.mappingKey}) <= 120`),
  ],
);

export const fiscalPeriods = pgTable(
  "fiscal_periods",
  {
    // First day of the Asia/Jakarta calendar month. No row = open.
    month: date("month", { mode: "string" }).primaryKey(),
    status: text("status").$type<FiscalPeriodStatus>().notNull().default("open"),
    closedAt: timestamp("closed_at", { withTimezone: true, mode: "date" }),
    closedByStaffUserId: uuid("closed_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    // The last reopen (each one is also in audit_log). Reason is required (D-23).
    reopenedAt: timestamp("reopened_at", { withTimezone: true, mode: "date" }),
    reopenedByStaffUserId: uuid("reopened_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    reopenedReason: text("reopened_reason"),
    // Migration 0052 (Session 4, plan §7): the written reason when the month was closed while it
    // still had open posting issues ("explicit, reasoned override"). Only on a closed month; a
    // reopen clears it, the next close sets it again if needed. Each close is also in audit_log.
    closeOverrideReason: text("close_override_reason"),
    ...timestamps(),
  },
  (table) => [
    index("fiscal_periods_closed_by_staff_user_id_idx").on(table.closedByStaffUserId),
    index("fiscal_periods_reopened_by_staff_user_id_idx").on(table.reopenedByStaffUserId),
    check("fiscal_periods_month_check", sql`extract(day from ${table.month}) = 1`),
    check("fiscal_periods_status_check", checkIn(table.status, FISCAL_PERIOD_STATUSES)),
    check(
      "fiscal_periods_closed_stamp_check",
      sql`${table.status} <> 'closed' or (${table.closedAt} is not null and ${table.closedByStaffUserId} is not null)`,
    ),
    check(
      "fiscal_periods_reopen_stamp_check",
      sql`(${table.reopenedAt} is null and ${table.reopenedByStaffUserId} is null and ${table.reopenedReason} is null)
        or (${table.reopenedAt} is not null and ${table.reopenedByStaffUserId} is not null
            and ${table.reopenedReason} is not null and btrim(${table.reopenedReason}) <> '' and char_length(${table.reopenedReason}) <= 500)`,
    ),
    check(
      "fiscal_periods_close_override_reason_check",
      sql`${table.closeOverrideReason} is null
        or (${table.status} = 'closed' and btrim(${table.closeOverrideReason}) <> '' and char_length(${table.closeOverrideReason}) <= 500)`,
    ),
  ],
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // JU-YYYYMM-NNNN, generated under a per-month advisory lock (same idiom as document numbers).
    entryNo: text("entry_no").notNull().unique(),
    // The date the entry counts on (Jakarta day). Moved to the first open month when the source's
    // own month is closed; source_date then keeps the original.
    entryDate: date("entry_date", { mode: "string" }).notNull(),
    sourceDate: date("source_date", { mode: "string" }),
    // The posting key (source_type, source_id, source_event): ('order', '<uuid>', 'recognised'),
    // ('tax', 'pph_final', '2027-01'). All three or none.
    sourceType: text("source_type"),
    sourceId: text("source_id"),
    sourceEvent: text("source_event"),
    ruleVersion: integer("rule_version"),
    kind: text("kind").$type<JournalEntryKind>().notNull(),
    reversesEntryId: uuid("reverses_entry_id").unique(),
    // Stamped once, when this entry's reversal is inserted (the only UPDATE journals ever get).
    reversedByEntryId: uuid("reversed_by_entry_id").unique(),
    // Migration 0070 (D-29, "Ubah jurnal"): on a manual journal posted by an edit, the manual journal it
    // replaces. The edit reverses that original (in its own, open month) and posts this one in the same
    // transaction (0070's deferred trigger checks it at commit). Unique: an original is replaced once.
    // The original's "diganti oleh" is read through this column, so the original is never updated for it.
    replacesEntryId: uuid("replaces_entry_id").unique(),
    description: text("description").notNull(),
    // NULL for the posting runner; the staff member for manual/opening entries.
    postedByStaffUserId: uuid("posted_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    // sha256 of the normalised lines, so the runner can tell "unchanged" from "changed".
    contentHash: text("content_hash"),
    // Migration 0052 (Session 4, plan §5): the optional attachment of a manual or opening journal
    // (bank statement, dashboard screenshot), a private_files row of purpose journal_attachment
    // pinned by the composite FK. Written with the entry, never changed (append-only).
    attachmentFileId: uuid("attachment_file_id").unique(),
    attachmentFilePurpose: text("attachment_file_purpose").$type<PrivateFilePurpose>(),
    // Forced to now() (the transaction start) on insert: lines may only be added in the same
    // transaction that created the entry.
    ...createdAtOnly(),
  },
  (table) => [
    foreignKey({ columns: [table.reversesEntryId], foreignColumns: [table.id], name: "journal_entries_reverses_entry_id_fk" })
      .onDelete("restrict")
      .onUpdate("restrict"),
    foreignKey({ columns: [table.reversedByEntryId], foreignColumns: [table.id], name: "journal_entries_reversed_by_entry_id_fk" })
      .onDelete("restrict")
      .onUpdate("restrict"),
    foreignKey({ columns: [table.replacesEntryId], foreignColumns: [table.id], name: "journal_entries_replaces_entry_id_fk" })
      .onDelete("restrict")
      .onUpdate("restrict"),
    foreignKey({
      columns: [table.attachmentFileId, table.attachmentFilePurpose],
      foreignColumns: [privateFiles.id, privateFiles.purpose],
      name: "journal_entries_attachment_file_fk",
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    // D-22 (Session 4): the books have exactly one active opening journal, dated the cut-over day.
    // A wrong one is reversed and entered again (the reversal frees this index).
    uniqueIndex("journal_entries_one_active_opening")
      .on(table.kind)
      .where(sql`${table.kind} = 'opening' and ${table.reversedByEntryId} is null`),
    // At most one active journal per posting key; superseded ones stay with their reversal.
    uniqueIndex("journal_entries_active_source_key")
      .on(table.sourceType, table.sourceId, table.sourceEvent)
      .where(sql`${table.sourceType} is not null and ${table.reversedByEntryId} is null and ${table.kind} <> 'reversal'`),
    index("journal_entries_entry_date_idx").on(table.entryDate),
    index("journal_entries_source_idx").on(table.sourceType, table.sourceId),
    index("journal_entries_posted_by_staff_user_id_idx").on(table.postedByStaffUserId),
    check("journal_entries_entry_no_check", sql`${table.entryNo} ~ '^JU-[0-9]{6}-[0-9]{4,}$'`),
    // Session 12 (migration 0056): the number's YYYYMM is the entry's own month (nextEntryNo always
    // numbers by entry_date). extract() on a date is immutable. The date floor was the December 2026
    // trial month (0056); migration 0066 lowered it to the earliest possible books start, 1 Oct 2026
    // (books-from-october.md §3.1). The engine still posts nothing before accounting_books.books_start.
    check(
      "journal_entries_entry_no_month_check",
      sql`substr(${table.entryNo}, 4, 6) = (extract(year from ${table.entryDate})::int * 100 + extract(month from ${table.entryDate})::int)::text`,
    ),
    check("journal_entries_entry_date_floor_check", sql`${table.entryDate} >= ${sql.raw(`'${ACCOUNTING_BOOKS_FLOOR}'`)}`),
    check("journal_entries_kind_check", checkIn(table.kind, JOURNAL_ENTRY_KINDS)),
    check(
      "journal_entries_source_key_check",
      sql`(${table.sourceType} is null and ${table.sourceId} is null and ${table.sourceEvent} is null)
        or (${table.sourceType} ~ '^[a-z][a-z0-9_]{0,39}$' and btrim(${table.sourceId}) <> '' and char_length(${table.sourceId}) <= 100
            and ${table.sourceEvent} ~ '^[a-z0-9][a-z0-9_:-]{0,39}$')`,
    ),
    // A system journal always names its source and the rule version that produced it.
    check("journal_entries_system_source_check", sql`${table.kind} <> 'system' or (${table.sourceType} is not null and ${table.ruleVersion} is not null)`),
    check("journal_entries_rule_version_check", sql`${table.ruleVersion} is null or ${table.ruleVersion} >= 1`),
    check("journal_entries_reversal_check", sql`(${table.kind} = 'reversal') = (${table.reversesEntryId} is not null)`),
    check(
      "journal_entries_not_self_check",
      sql`${table.reversesEntryId} is distinct from ${table.id} and ${table.reversedByEntryId} is distinct from ${table.id}`,
    ),
    // D-29: only a manual journal replaces another, and never itself.
    check(
      "journal_entries_replaces_check",
      sql`${table.replacesEntryId} is null or (${table.kind} = 'manual' and ${table.replacesEntryId} <> ${table.id})`,
    ),
    // Manual and opening journals are always someone's.
    check("journal_entries_manual_actor_check", sql`${table.kind} not in ('manual', 'opening') or ${table.postedByStaffUserId} is not null`),
    check("journal_entries_description_check", sql`btrim(${table.description}) <> '' and char_length(${table.description}) <= 500`),
    // The one opening journal is the 1 Oct 2026 in-kind capital contribution (Q-3), dated the books'
    // first day (0068; was the old cut-over 2027-01-01, 0052). The 30 Sep 2026 opening balance is zero.
    check("journal_entries_opening_date_check", sql`${table.kind} <> 'opening' or ${table.entryDate} = ${sql.raw(`'${ACCOUNTING_BOOKS_START}'`)}`),
    check(
      "journal_entries_attachment_check",
      sql`(${table.attachmentFileId} is null) = (${table.attachmentFilePurpose} is null)
        and (${table.attachmentFilePurpose} is null or (${table.attachmentFilePurpose} = 'journal_attachment' and ${table.kind} in ('manual', 'opening')))`,
    ),
    check("journal_entries_content_hash_check", sql`${table.contentHash} is null or ${table.contentHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const journalLines = pgTable(
  "journal_lines",
  {
    entryId: uuid("entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict", onUpdate: "restrict" }),
    lineNo: integer("line_no").notNull(),
    accountCode: text("account_code")
      .notNull()
      .references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // Whole rupiah; exactly one side is positive.
    debit: bigint("debit", { mode: "number" }).notNull().default(0),
    credit: bigint("credit", { mode: "number" }).notNull().default(0),
    memo: text("memo"),
    // Dimensions, where known (sub-ledgers by channel, supplier, order, cash account).
    channelId: text("channel_id")
      .$type<ChannelId>()
      .references(() => channels.id, { onDelete: "restrict" }),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "restrict" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    cashAccountCode: text("cash_account_code").references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.entryId, table.lineNo], name: "journal_lines_pkey" }),
    index("journal_lines_account_code_idx").on(table.accountCode),
    index("journal_lines_channel_id_idx").on(table.channelId),
    index("journal_lines_supplier_id_idx").on(table.supplierId),
    index("journal_lines_order_id_idx").on(table.orderId),
    index("journal_lines_cash_account_code_idx").on(table.cashAccountCode),
    check("journal_lines_line_no_check", sql`${table.lineNo} >= 1`),
    check("journal_lines_amount_check", sql`${table.debit} >= 0 and ${table.credit} >= 0 and ((${table.debit} > 0) <> (${table.credit} > 0))`),
    check("journal_lines_memo_check", sql`${table.memo} is null or (btrim(${table.memo}) <> '' and char_length(${table.memo}) <= 500)`),
  ],
);

export const postingRuns = pgTable(
  "posting_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    trigger: text("trigger").$type<PostingRunTrigger>().notNull(),
    triggeredByStaffUserId: uuid("triggered_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    status: text("status").$type<PostingRunStatus>().notNull().default("running"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    insertedCount: integer("inserted_count").notNull().default(0),
    reversedCount: integer("reversed_count").notNull().default(0),
    unchangedCount: integer("unchanged_count").notNull().default(0),
    issueCount: integer("issue_count").notNull().default(0),
    // Migration 0066 (books-from-october.md §4.1): keys the runner's guards left alone. newer_rule = an
    // active journal written by a higher rule_version than the running rule's (a rolled-back release
    // never re-derives a newer one's journals); before_books = an active journal dated before the
    // books start that a `none` outcome would otherwise have reversed.
    newerRuleCount: integer("newer_rule_count").notNull().default(0),
    beforeBooksCount: integer("before_books_count").notNull().default(0),
    error: text("error"),
  },
  (table) => [
    index("posting_runs_started_at_idx").on(table.startedAt),
    index("posting_runs_triggered_by_staff_user_id_idx").on(table.triggeredByStaffUserId),
    check("posting_runs_trigger_check", checkIn(table.trigger, POSTING_RUN_TRIGGERS)),
    check("posting_runs_status_check", checkIn(table.status, POSTING_RUN_STATUSES)),
    check("posting_runs_manual_actor_check", sql`${table.trigger} <> 'manual' or ${table.triggeredByStaffUserId} is not null`),
    check("posting_runs_finished_check", sql`(${table.status} = 'running') = (${table.finishedAt} is null) and (${table.finishedAt} is null or ${table.finishedAt} >= ${table.startedAt})`),
    check(
      "posting_runs_counts_check",
      sql`${table.insertedCount} >= 0 and ${table.reversedCount} >= 0 and ${table.unchangedCount} >= 0 and ${table.issueCount} >= 0`,
    ),
    check("posting_runs_error_check", sql`(${table.status} = 'failed') = (${table.error} is not null)`),
    check("posting_runs_guard_counts_check", sql`${table.newerRuleCount} >= 0 and ${table.beforeBooksCount} >= 0`),
  ],
);

// ---------- Awal pembukuan, migration 0066 ----------
// docs/plans/books-from-october.md §3.1, §4.1 (release A, S1): the first day the engine posts, as data
// instead of a constant, so a later migration can move it (0068: 2026-10-01) and every release reads
// the same value (getBooksStart in packages/accounting). Exactly one row (id = 1), inserted by 0066
// with 2026-12-01 (the old trial month, unchanged behaviour), moved to 2026-10-01 by 0068. Hand-authored trigger accounting_books_guard
// (0066): DELETE is refused always; INSERT and UPDATE are refused unless current_user owns the table
// (the migrator, never the app role `ammari_app`). The app never writes it: a change is a migration.
export const accountingBooks = pgTable(
  "accounting_books",
  {
    id: integer("id").primaryKey().default(1),
    booksStart: date("books_start", { mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check("accounting_books_single_row_check", sql`${table.id} = 1`),
    check(
      "accounting_books_books_start_check",
      sql`${table.booksStart} >= ${sql.raw(`'${ACCOUNTING_BOOKS_FLOOR}'`)} and extract(day from ${table.booksStart}) = 1`,
    ),
  ],
);

export const postingIssues = pgTable(
  "posting_issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    sourceEvent: text("source_event").notNull(),
    // The source event's own Jakarta date, so month close can find the month's open issues.
    sourceDate: date("source_date", { mode: "string" }),
    // "unmapped_expense_category", "missing_marketplace_ship_date", ... (UI text in apps/admin).
    issueCode: text("issue_code").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    lastRunId: uuid("last_run_id").references(() => postingRuns.id, { onDelete: "restrict" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    // One open issue per (key, code): a re-run refreshes last_seen_at instead of duplicating.
    uniqueIndex("posting_issues_open_key")
      .on(table.sourceType, table.sourceId, table.sourceEvent, table.issueCode)
      .where(sql`${table.resolvedAt} is null`),
    index("posting_issues_open_source_date_idx").on(table.sourceDate).where(sql`${table.resolvedAt} is null`),
    index("posting_issues_last_run_id_idx").on(table.lastRunId),
    check("posting_issues_source_type_check", sql`${table.sourceType} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("posting_issues_source_id_check", sql`btrim(${table.sourceId}) <> '' and char_length(${table.sourceId}) <= 100`),
    check("posting_issues_source_event_check", sql`${table.sourceEvent} ~ '^[a-z0-9][a-z0-9_:-]{0,39}$'`),
    check("posting_issues_issue_code_check", sql`${table.issueCode} ~ '^[a-z][a-z0-9_]{0,59}$'`),
    check("posting_issues_seen_check", sql`${table.lastSeenAt} >= ${table.firstSeenAt}`),
    check("posting_issues_resolved_check", sql`${table.resolvedAt} is null or ${table.resolvedAt} >= ${table.firstSeenAt}`),
  ],
);

export const taxSettings = pgTable(
  "tax_settings",
  {
    // The row in force for a month is the latest effective_from on or before it (D-20).
    effectiveFrom: date("effective_from", { mode: "string" }).primaryKey(),
    taxpayerType: text("taxpayer_type").$type<TaxpayerType>().notNull(),
    taxpayerLabel: text("taxpayer_label").notNull(),
    npwpRegisteredYear: integer("npwp_registered_year"),
    // Basis points: 50 = 0,5%.
    rateBps: integer("rate_bps").notNull(),
    // Whole rupiah of yearly gross sales that are tax-free (Rp500 juta).
    annualExemptionAmount: bigint("annual_exemption_amount", { mode: "number" }).notNull(),
    // Last day the rate applies; NULL = no end. After it no accrual is proposed and close warns.
    rateValidUntil: date("rate_valid_until", { mode: "string" }),
    note: text("note"),
    updatedByStaffUserId: uuid("updated_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    ...timestamps(),
  },
  (table) => [
    index("tax_settings_updated_by_staff_user_id_idx").on(table.updatedByStaffUserId),
    check("tax_settings_effective_from_check", sql`extract(day from ${table.effectiveFrom}) = 1`),
    check("tax_settings_taxpayer_type_check", checkIn(table.taxpayerType, TAXPAYER_TYPES)),
    check("tax_settings_taxpayer_label_check", sql`btrim(${table.taxpayerLabel}) <> '' and char_length(${table.taxpayerLabel}) <= 120`),
    check("tax_settings_npwp_year_check", sql`${table.npwpRegisteredYear} is null or ${table.npwpRegisteredYear} between 1980 and 2100`),
    check("tax_settings_rate_bps_check", sql`${table.rateBps} between 0 and 10000`),
    check("tax_settings_exemption_check", sql`${table.annualExemptionAmount} >= 0`),
    check("tax_settings_valid_until_check", sql`${table.rateValidUntil} is null or ${table.rateValidUntil} >= ${table.effectiveFrom}`),
    check("tax_settings_note_check", sql`${table.note} is null or (btrim(${table.note}) <> '' and char_length(${table.note}) <= 500)`),
  ],
);

// ---------- Pembayaran pesanan manual, migration 0053 ----------
// docs/plans/accounting.md §8 Session 6, D-3: how a manual order (any non-checkout,
// non-marketplace order) was paid and into which Kas & Bank account the money went, so rule S6
// (Session 9) posts it there instead of guessing. One row per order, written by the order form
// (in the order's own transaction), by "Siap Kirim" on an order waiting for payment (with the
// transition), or by "Isi cara bayar" for an older order; a correction overwrites it (audited).
// Hand-authored trigger order_manual_payments_guard (0053): only a manual order whose stock has
// left (it reached "Siap Kirim", so it was paid, D-3) gets a row; the account is read FOR SHARE
// and must be an active, postable Kas & Bank account (same race reasoning as
// account_mappings_guard_target); order_id never changes. An order without a row is a posting
// issue for S6, never a default account.
export const orderManualPayments = pgTable(
  "order_manual_payments",
  {
    orderId: uuid("order_id")
      .primaryKey()
      .references(() => orders.id, { onDelete: "restrict", onUpdate: "restrict" }),
    method: text("method").$type<ManualOrderPaymentMethod>().notNull(),
    cashAccountCode: text("cash_account_code")
      .notNull()
      .references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // The Jakarta calendar day the money came in, as staff recorded it.
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    // Whoever recorded or last changed it; created_at/updated_at say when.
    recordedByStaffUserId: uuid("recorded_by_staff_user_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "restrict" }),
    // Migration 0067 (docs/plans/books-from-october.md §3.2, Q-2). NULL = the money reached the business
    // account in cash_account_code, as before 0067. 'owner_personal' = it went to the owner's personal
    // account: posted Dr received_into.owner_personal (3-1002 Prive) from S4, and cash_account_code (still
    // NOT NULL) is ignored for the row. order_manual_payments_guard refuses 1-1201 Bank Ammari for a
    // payment dated before 2026-10-09 when received_into is NULL.
    receivedInto: text("received_into").$type<ReceivedIntoDestination>(),
    ...timestamps(),
  },
  (table) => [
    index("order_manual_payments_cash_account_code_idx").on(table.cashAccountCode),
    index("order_manual_payments_recorded_by_staff_user_id_idx").on(table.recordedByStaffUserId),
    check("order_manual_payments_method_check", checkIn(table.method, MANUAL_ORDER_PAYMENT_METHODS)),
    check("order_manual_payments_received_into_check", sql`${table.receivedInto} is null or ${checkIn(table.receivedInto, RECEIVED_INTO_DESTINATIONS)}`),
    check("order_manual_payments_cash_account_check", sql`${table.cashAccountCode} ~ ${sql.raw(`'${CASH_BANK_ACCOUNT_CODE_PATTERN}'`)}`),
  ],
);

// ---------- Aset tetap dan penyusutan, migration 0055 ----------
// docs/plans/accounting.md §5.3, Session 11, D-19: straight line from the acquisition month, life
// from the tax group (a setting, fixed_asset_groups), zero residual, capitalisation threshold
// Rp1.000.000 (a setting, fixed_asset_settings). The register is a source record: the posting
// runner (packages/accounting rules/fixed-assets.ts) derives the acquisition, the monthly
// depreciation and the disposal journals from it, so an edit or a void is re-derived (reverse +
// repost, into the first open month when the original month is closed, D-23). Rows are never
// deleted (a wrong one is voided with a written reason); every write is audited.

export const fixedAssetGroups = pgTable(
  "fixed_asset_groups",
  {
    // "group_1", "group_2".
    code: text("code").primaryKey(),
    label: text("label").notNull(),
    usefulLifeMonths: integer("useful_life_months").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    updatedByStaffUserId: uuid("updated_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    ...timestamps(),
  },
  (table) => [
    index("fixed_asset_groups_updated_by_staff_user_id_idx").on(table.updatedByStaffUserId),
    check("fixed_asset_groups_code_check", sql`${table.code} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("fixed_asset_groups_label_check", sql`btrim(${table.label}) <> '' and char_length(${table.label}) <= 60`),
    check("fixed_asset_groups_life_check", sql`${table.usefulLifeMonths} between 1 and 600`),
  ],
);

/** One row (id = 1). */
export const fixedAssetSettings = pgTable(
  "fixed_asset_settings",
  {
    id: integer("id").primaryKey(),
    // Whole rupiah: an asset costing less is an ordinary expense (D-19).
    capitalizationThreshold: bigint("capitalization_threshold", { mode: "number" }).notNull(),
    updatedByStaffUserId: uuid("updated_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    ...timestamps(),
  },
  (table) => [
    index("fixed_asset_settings_updated_by_staff_user_id_idx").on(table.updatedByStaffUserId),
    check("fixed_asset_settings_singleton_check", sql`${table.id} = 1`),
    check("fixed_asset_settings_threshold_check", sql`${table.capitalizationThreshold} >= 0`),
  ],
);

export const fixedAssets = pgTable(
  "fixed_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    groupCode: text("group_code")
      .notNull()
      .references(() => fixedAssetGroups.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // Copied from the group when the asset is saved: a later edit of the group never re-writes
    // this asset's schedule.
    usefulLifeMonths: integer("useful_life_months").notNull(),
    acquisitionDate: date("acquisition_date", { mode: "string" }).notNull(),
    cost: bigint("cost", { mode: "number" }).notNull(),
    // 1-21xx (the asset class) and its 1-219x Akumulasi penyusutan.
    assetAccountCode: text("asset_account_code")
      .notNull()
      .references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    accumulatedAccountCode: text("accumulated_account_code")
      .notNull()
      .references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // The credit side of the acquisition journal: a Kas & Bank account or a liability (bought on
    // credit). NULL = the purchase is already in the books (the opening balance, or another
    // journal), so no acquisition journal is posted.
    fundingAccountCode: text("funding_account_code").references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // Disposal (sold, scrapped): the Jakarta day, the money received (0 when scrapped) and the
    // Kas & Bank account it went to.
    disposedOn: date("disposed_on", { mode: "string" }),
    disposalProceeds: bigint("disposal_proceeds", { mode: "number" }),
    disposalCashAccountCode: text("disposal_cash_account_code").references(() => accounts.code, { onDelete: "restrict", onUpdate: "restrict" }),
    // A wrongly registered asset: every journal it produced is reversed by the next posting run.
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "date" }),
    voidReason: text("void_reason"),
    note: text("note"),
    createdByStaffUserId: uuid("created_by_staff_user_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "restrict" }),
    updatedByStaffUserId: uuid("updated_by_staff_user_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "restrict" }),
    ...timestamps(),
  },
  (table) => [
    index("fixed_assets_group_code_idx").on(table.groupCode),
    index("fixed_assets_asset_account_code_idx").on(table.assetAccountCode),
    index("fixed_assets_accumulated_account_code_idx").on(table.accumulatedAccountCode),
    index("fixed_assets_funding_account_code_idx").on(table.fundingAccountCode),
    index("fixed_assets_disposal_cash_account_code_idx").on(table.disposalCashAccountCode),
    index("fixed_assets_created_by_staff_user_id_idx").on(table.createdByStaffUserId),
    index("fixed_assets_updated_by_staff_user_id_idx").on(table.updatedByStaffUserId),
    check("fixed_assets_name_check", sql`btrim(${table.name}) <> '' and char_length(${table.name}) <= 120`),
    check("fixed_assets_life_check", sql`${table.usefulLifeMonths} between 1 and 600`),
    check("fixed_assets_cost_check", sql`${table.cost} > 0`),
    check("fixed_assets_asset_account_check", sql`${table.assetAccountCode} ~ '^1-2[0-9]{3}$'`),
    check("fixed_assets_accumulated_account_check", sql`${table.accumulatedAccountCode} ~ '^1-2[0-9]{3}$' and ${table.accumulatedAccountCode} <> ${table.assetAccountCode}`),
    check("fixed_assets_funding_account_check", sql`${table.fundingAccountCode} is null or ${table.fundingAccountCode} ~ '^(1-1[12][0-9]{2}|2-[0-9]{4})$'`),
    check(
      "fixed_assets_disposal_check",
      sql`(${table.disposedOn} is null and ${table.disposalProceeds} is null and ${table.disposalCashAccountCode} is null)
        or (${table.disposedOn} is not null and ${table.disposedOn} >= ${table.acquisitionDate}
            and ${table.disposalProceeds} is not null and ${table.disposalProceeds} >= 0
            and (${table.disposalProceeds} = 0) = (${table.disposalCashAccountCode} is null)
            and (${table.disposalCashAccountCode} is null or ${table.disposalCashAccountCode} ~ ${sql.raw(`'${CASH_BANK_ACCOUNT_CODE_PATTERN}'`)}))`,
    ),
    check(
      "fixed_assets_void_check",
      sql`(${table.voidedAt} is null and ${table.voidReason} is null)
        or (${table.voidedAt} is not null and ${table.voidReason} is not null and btrim(${table.voidReason}) <> '' and char_length(${table.voidReason}) <= 500)`,
    ),
    check("fixed_assets_note_check", sql`${table.note} is null or (btrim(${table.note}) <> '' and char_length(${table.note}) <= 500)`),
  ],
);
