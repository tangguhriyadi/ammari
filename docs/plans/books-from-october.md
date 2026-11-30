# Books from 1 October 2026, "Dibayar dari", and multi-attachments

Status: **S1 to S10 done** (plan 29 Nov 2026; built 29 and 30 Nov 2026; S10, the docs session, 30 Nov
2026). **S7 to S9 (0069, attachments and the uploader) are not yet on prod** at the time of writing
(30 Nov 2026). The "not yet deployed" wording in older notes below describes the day each was built.
The owner-run steps in §11 and the back-entry in §15 are not sessions and are not covered by this
status. Owner decisions
A1-A6 and B7-B11 were given on 29 Nov 2026. All questions in §14 were answered by the owner on 29 Nov
2026, and **all are final**: on 29 Nov 2026 the owner decided Q-1 to Q-9 (and the husband's-name bank
account note) as final; the accountant will not sign off separately, so nothing in this plan waits on
the accountant. Sessions start after the launch (from 8 Dec 2026, Q-14). A **[Q-n]** marker below
points to the answer in §14.

Read with: [accounting.md](accounting.md) (§2 engine, §4 rules, §5.4 opening/trial, §7 close,
§8 sessions, §12 runbook, §13 go-live), [accounting-decisions.md](accounting-decisions.md) (D-1 to
D-25), [purchase-payments.md](purchase-payments.md) (§4 to §6: private bucket, proofs, processing),
[expense-master-data.md](expense-master-data.md), [growth.md](growth.md) §3 to §7 (Iklan & Biaya).

---

## 0. Owner decisions (29 Nov 2026, verbatim scope)

**A. Books start 1 October 2026** (was: December 2026 trial month, official books from 1 Jan 2027).

1. Official books start 2026-10-01. The opening balance as of 30 Sep 2026 is zero (NIB issued
   2 Oct 2026). December is no longer a trial month.
2. Every Oct-Nov transaction is posted by the engine like any later month: purchases (POs, and the
   legacy pre-PO purchases at `/purchases/legacy`, which have no payment rows: each is treated as
   paid in full on its purchase date), goods receipts, production, expenses, ads, orders (cancelled
   test orders post nothing), payments.
3. Oct-Nov purchases and expenses were paid from the owner's personal account: default funding
   source "Dana pribadi pemilik" = Cr Modal pemilik (equity contribution). Editable per
   transaction until the month is closed.
4. October and November are closed as soon as they are reviewed (D-23's "by the 10th" does not
   apply to these two past months).
5. PPh final is computed by the engine as usual (Oct-Nov revenue is near zero).
6. Going forward ("a"): every expense, ad spend, PO payment, production payment and legacy purchase
   records **"Dibayar dari"**: Bank Ammari / Kas / Dana pribadi pemilik (setoran modal), posted
   accordingly. Never defaulted silently for new records after go-live.

**B. Attachments with descriptions.**

7. Every money-out record: Biaya, Iklan, PO payments, production payments, legacy purchases, manual
   journals.
8. Min 1, max 10 attachments per record. Images (compressed as today) and PDF (checked as today).
9. Each attachment needs a description, 3-200 characters.
10. Existing single proofs become attachment #1 with description "Bukti bayar" (editable).
11. Attachments can be added any time. Saved ones are never deleted, only voided with a reason
    (append-only, like payments), audit-logged.

---

## 1. What exists today (verified 29 Nov 2026, HEAD `f6a223c`, prod runs 0001-0065 + R1's `ammari_app`)

### 1.1 Where the books' dates are pinned

| Where | Value | Effect |
|---|---|---|
| `packages/db/src/schema/constants.ts` `ACCOUNTING_TRIAL_MONTH` | `2026-12-01` | `POSTING_START_DATE` (`packages/accounting/src/dates.ts`) = this: every rule returns `none` for an event dated earlier. |
| same, `ACCOUNTING_CUTOVER_DATE` | `2027-01-01` | `OFFICIAL_BOOKS_START` (`books.ts`): splits trial books (Dec) from official books. |
| 0049 `fiscal_periods_trial_month_open_check` | `2026-12-01` | December can never be closed. |
| 0052 `journal_entries_opening_date_check` | `2027-01-01` | The one opening journal is dated the cut-over day. |
| 0056 `journal_entries_entry_date_floor_check` | `>= 2026-12-01` | No journal before the trial month. |
| 0049 initial `tax_settings` row | `effective_from 2026-12-01`, ends `2026-12-31` | No row covers Oct-Nov: the close would post no PPh and warn. |
| `TIKTOK_BACKFILL_FLOOR` (`schema/tiktok.ts`) | trial month | TikTok history is never fetched before 1 Dec. |
| `manual-journal-input.ts` `beforeBooks` | trial month | A manual journal before 1 Dec is refused. |
| `opening-balance.ts`, `periods.ts`, `period-rules.ts`, `statements.ts`, `reconciliation.ts`, `statement-content.ts`, `tiktok-reconciliation.ts`, `queries.ts`, reconciliation page | `OFFICIAL_BOOKS_START` / `TRIAL_BOOKS_START` | Opening wizard (posts from 1 Jan 2027 only), close order "ascending from January 2027", Dec never closes, report segments, PPh year start `max(year start, 2027-01-01)`. |

Since nothing is dated on or after 1 Dec yet, the engine has posted **no system journal on prod**
(every source event is before `POSTING_START_DATE`). Manual journals may already exist on prod or
dev dated in December 2026 ("practice only", §5.4); under this plan they would become official
(runbook §11, step P2).

### 1.2 Money-out records

| Record | Table | Funding today | Proof today |
|---|---|---|---|
| Biaya and Iklan | `business_expenses` (one table; Iklan = categories of kind `ad`/`endorsement`, `/ads`; Biaya = operating, `/expenses`) | `method` cash/transfer/card/platform_balance → `cash.method.*` (1-1101/1-1201), platform_balance → Saldo Penjual / 1-1305 (E1, M4) | `proof_file_id` NOT NULL UNIQUE, purpose `expense_proof` |
| PO payments | `supplier_payments` target `purchase` | `method` cash/transfer → `cash.method.*` (P3/P4, `purchase_chain` v2) | `proof_file_id` NOT NULL UNIQUE, purpose `payment_proof` |
| Production payments | `supplier_payments` target `production_batch` | same (R4, `production_chain` v2) | same |
| Legacy purchases | `fabric_stock_movements` / `accessory_movements` `type='purchase'`, `ref_type <> 'goods_receipt'`; read-only history since 0024 (19 Oct 2026); `value_amount` = total paid, `purchased_at` date, free-text supplier; voidable by a `purchase_void` row | none: the engine raises `legacy_raw_purchase` (`rules/raw-materials.ts`) for one dated on/after the start | none |
| Manual journals | `journal_entries` kind `manual`/`opening` | lines pick accounts directly | optional, one: `attachment_file_id` (purpose `journal_attachment`, 0052) |

`business_expenses` and `supplier_payments` are append-only through
`prevent_voidable_record_mutation()` (0038): only the void triple may be set, once. The movement
tables are append-only through their own triggers (only the void stamp). `journal_entries` is
immutable except the reversal stamp.

Files: `private_files` (immutable), private R2 bucket, served only through
`GET /api/private-files/[fileId]` (`findServablePrivateFile` must find a referencing record; per
purpose permissions `PRIVATE_FILE_VIEW_PERMISSIONS`). Processing (`proof-processing.ts`): magic-byte
sniff, images → JPEG (max edge 2000 px, quality ladder 82/76/70 to ≤ 600 KB, metadata dropped), PDF
byte-for-byte ≤ 10 MB and refused when it carries JavaScript/Launch/EmbeddedFile/RichMedia, input
≤ 10 MB, client downscale first (`client-image-resize.ts`), server-action body limit 12 MB. The file
row is inserted only inside the record's transaction (purchase-payments.md §5.7).

### 1.3 What Oct-Nov data looks like (from migration dates, to be confirmed by the pre-checks, §11 P1)

The app grew during October, so October's records are uneven:

- Before 0024/0025 (19 Oct): raw purchases are legacy single rows; production batches stocked
  finished goods **at posting** (`legacy_batch_stock` issue today).
- Before 0038 (24 Oct): no supplier or tailor payments recorded.
- Before 0042 (27 Oct): no business expenses recorded at all.
- Before 0011 (9 Oct): finished-goods adjustments valued 0. Before 0046 (21 Nov): colourless fabric.
- Before 0053 (26 Nov): no manual-order payment records (`manual_payment_missing`).
- Shopee: there were **no real Shopee orders in Oct-Nov**, and import 7c is already done
  (28 Nov 2026). Nothing in Oct-Nov waits on Shopee (Q-14).
- The business bank account (1-1201, renamed "Bank Ammari", Q-12) was opened on **9 Oct 2026**.
  Nothing before that date can have been paid from or into it.

So "post Oct-Nov like any month" also means the owner **back-enters** what the app did not record
then (expenses before 27 Oct, payments before 24 Oct, manual-order payments; the full list is the
checklist in §15), and two engine gaps are closed here (legacy purchases, legacy batches).

---

## 2. Design overview

1. **The books start becomes data, not a constant**, and the runner learns to leave alone what it
   does not understand. This ships first, alone (release A), so that every later release can be
   rolled back to it safely (§9).
2. **One set of books from 2026-10-01.** The trial segment is removed; `bookSegmentOf` returns
   `before` or `official`. The opening balance as of 30 Sep 2026 is zero, so the official books
   start empty. Anything that already existed before 1 Oct (stock, tools, balances) is booked **on
   1 Oct 2026 as an in-kind capital contribution** (Cr 3-1001 Modal pemilik, Q-3). The opening wizard
   becomes a "Saldo awal" page: a zero check for 30 Sep plus that one 1 Oct contribution journal.
3. **"Dibayar dari"** (`paid_from`: `bank` | `cash` | `owner_personal`) on every money-out record,
   posted through three new mapping keys. Oct-Nov rows are backfilled to `owner_personal`, rows dated
   from 1 Dec are left NULL and become a posting issue until someone picks. "Bank Ammari" cannot be
   chosen for a date before 2026-10-09 (the account did not exist yet, Q-12). The choice need not
   match the payment method; unusual combinations only show a warning (Q-10).
4. **Money received into a personal account** in Oct-Nov (manual-order payments, marketplace
   withdrawals, TikTok payouts) posts as **Prive** (Dr 3-1002, Q-2): a fourth choice on the
   manual-order payment and a per-payout override for TikTok.
5. **Legacy purchases and legacy batches post** (new rule; `production_chain` v3).
6. **Attachments** move to one append-only table `record_attachments` (1-10 active per record, a
   description each), backfilled from the existing proof columns, which stay (expand only). Purchase
   document notas (`purchase_attachments`) move to the same table (Q-15).
7. **Close order**: October 2026 first, then November, then December (normal, by 10 Jan 2027),
   ascending as today. Closing December 2026 now also runs the 2026 year-end closing.

---

## 3. Migrations (all expand-only, safe for prod at 0065 with `ammari_app`)

Numbers assume nothing else lands first; renumber if needed. Each one: `drizzle-kit generate` for
the Drizzle-visible parts, hand-authored SQL for triggers and data, **read the file before
committing**, a `packages/db/test/migration-00xx.test.ts` (scratch database via
`@ammari/db/test-scratch`), and the app-role check (`check-app-role.ts`) stays green: new tables get
DML grants through R1's default privileges; add them to `PROTECTED_TABLES`
(`packages/db/src/ops/app-role.ts`) in the same release.

### 3.1 0066 `accounting_books_start` (release A, S1)

- New one-row table `accounting_books`: `id integer PK default 1 CHECK (id = 1)`, `books_start date
  NOT NULL CHECK (books_start >= '2026-10-01' and extract(day from books_start) = 1)`,
  `updated_at`. Inserted by the migration with **`2026-12-01`** (today's behaviour, unchanged).
  Trigger `accounting_books_guard`: refuses DELETE always, and UPDATE unless `current_user` owns the
  table (only the migrator, never `ammari_app`). The app never writes it; a change is a migration.
- `journal_entries_entry_date_floor_check`: drop and re-add as `entry_date >= '2026-10-01'` (a
  looser CHECK; every existing row passes, so the ADD validates instantly).
- `tax_settings`: insert a row `effective_from = '2026-10-01'` **copied from the live
  `2026-12-01` row** (`INSERT ... SELECT ... WHERE effective_from = '2026-12-01' ON CONFLICT DO
  NOTHING`), so an accountant's edit of that row is carried over. Values: individual, NPWP 2020,
  50 bps, Rp500.000.000, ends 2026-12-31. The exemption counts per tax year from 1 Jan 2026; Jan-Sep
  2026 had no turnover, so the row's values need no change **[Q-4]**.
- `posting_runs.newer_rule_count`, `.before_books_count` (integer NOT NULL DEFAULT 0, CHECK ≥ 0):
  the two runner guards' counters (§4.1). `accounting_books` joins `PROTECTED_TABLES`.
- Backward compatible: the previous release ignores the table, never writes a journal before
  1 Dec, never reads a 2026-10-01 tax row (no journal before 1 Dec exists), and its `posting_runs`
  writes leave the two counters at 0.

### 3.2 0067 `money_out_paid_from` (S2)

- Columns, all nullable, `text` + CHECK in (`bank`, `cash`, `owner_personal`):
  - `business_expenses.paid_from`, `.paid_from_set_at timestamptz`, `.paid_from_set_by_staff_user_id`
    (FK staff, NULL = set by this migration's backfill, shown as "Default, belum diperiksa").
  - `supplier_payments`: the same three.
- New table `legacy_purchase_funding` (legacy rows live in two stock ledgers that must not grow
  payment columns): `id`, `fabric_stock_movement_id uuid UNIQUE FK`, `accessory_movement_id uuid
  UNIQUE FK`, CHECK exactly one, `paid_from NOT NULL` (same CHECK), `set_at`, `set_by_staff_user_id`
  (NULL = backfill). A trigger refuses a target that is not a legacy purchase row (`type='purchase'
  and ref_type <> 'goods_receipt'`), and refuses DELETE.
- Method and source **need not agree** **[Q-10]**: no pairing CHECK, except the structural one on
  `business_expenses`: `method = 'platform_balance'` ⇒ `paid_from is null` (that money never left
  Bank, Kas or the owner). Unusual combinations (Kas with Transfer/Kartu, Bank Ammari with Tunai) are
  an app-side warning only (§7.1).
- **Bank Ammari date floor** **[Q-12]**: `paid_from = 'bank'` is refused for a record dated before
  **2026-10-09** (`business_expenses.expense_date`, the Jakarta date of `supplier_payments.paid_at`,
  `fabric/accessory_movements.purchased_at` through `legacy_purchase_funding`). Enforced in the
  BEFORE INSERT/UPDATE triggers below (a date conversion in a CHECK is not worth the immutability
  question); the app refuses first with "Rekening Bank Ammari baru dibuka 9 Oktober 2026. Pilih Dana
  pribadi pemilik."
- **Account rename** **[Q-12]**: `UPDATE accounts SET name = 'Bank Ammari' WHERE code = '1-1201' AND
  name = 'Bank utama'` (skips a name the accountant already changed). Code matches accounts by code,
  never by name, so the previous release is unaffected.
- **Money received into a personal account** **[Q-2]**:
  - `order_manual_payments.received_into` text nullable, CHECK in (`owner_personal`). NULL = the
    business account in `cash_account_code`, exactly as today. When set, the rule debits
    `received_into.owner_personal` instead of `cash_account_code` (which stays NOT NULL and is
    ignored for that row; S2 reads the 0053 guard trigger before choosing the final shape and keeps
    it expand-only). The Bank date floor also applies when `received_into` is NULL and
    `cash_account_code` is 1-1201.
  - New table `tiktok_payout_destinations`: TikTok payout id UNIQUE, `destination` NOT NULL CHECK in
    (`owner_personal`), `set_at`, `set_by_staff_user_id`, append-only except a removal stamp while the
    payout's month is open (same open-month rule as `paid_from`). A payout with a row posts Dr Prive
    instead of `cash.tiktok_payout`.
- **Trigger change (append-only kept):** a new function `prevent_money_out_mutation()` replaces
  `prevent_voidable_record_mutation()` on `business_expenses` and `supplier_payments` only (the
  function itself stays for `purchase_attachments`). It allows exactly what 0038 allowed, plus a change
  of the `paid_from` triple when: (a) from NULL to a value, at any time, also on a voided row (the
  backfill and a late fill of a voided record need it); or (b) from one value to another while the
  row is not voided **and the month of its date is not closed** (`fiscal_periods` read `FOR SHARE`,
  the same pattern as 0049's period lock). Never back to NULL. The same open-month rule guards
  `legacy_purchase_funding` updates. This is the DB half of "editable until the month is closed"; the
  app gives the Indonesian message first.
- **Backfill (data):** after the triggers, in the same migration:
  `UPDATE business_expenses SET paid_from = 'owner_personal' WHERE expense_date < '2026-12-01' AND
  method <> 'platform_balance' AND paid_from IS NULL`; the same for `supplier_payments` on `paid_at`;
  one `legacy_purchase_funding` row (`owner_personal`) for every legacy purchase row, voided ones
  included. Rows dated from 1 Dec stay NULL: never a silent default (A6). Today no such row should
  exist (pre-check P1 counts them).
- Mapping keys (reference data, `INSERT ... ON CONFLICT DO NOTHING`, CLAUDE.md rule):
  `paid_from.bank` → 1-1201, `paid_from.cash` → 1-1101, `paid_from.owner_personal` → **3-1001 Modal
  pemilik** (equity contribution, not a loan **[Q-1]**), `received_into.owner_personal` → **3-1002
  Prive** **[Q-2]**. `account_mappings_guard_target` (0051) gets the new family: `paid_from.bank`
  and `paid_from.cash` only a Kas & Bank account (like `cash.method.*`); `paid_from.owner_personal`
  and `received_into.owner_personal` only an equity account. Never 1-15xx (D-14 guard unchanged).
  The owner in the books is **Ajeng** (the taxpayer, D-20); money the husband spends on the business
  counts as paid in on her behalf, so it is the same `owner_personal` source.
- Backward compatible: the previous release does not name the columns or the new tables. Its INSERTs
  leave them NULL, which every CHECK accepts, and the new trigger allows what the old one allowed. A
  rollback leaves new records NULL, which posts as an issue (correct: nobody chose); a manual-order
  payment it records goes to `cash_account_code` as today.

### 3.3 0068 `books_from_october` (release B, S5)

- `UPDATE accounting_books SET books_start = '2026-10-01'`.
- Drop `fiscal_periods_trial_month_open_check` (December becomes closable; a relaxation).
- Replace `journal_entries_opening_date_check` with `kind <> 'opening' or entry_date = '2026-10-01'`.
  The opening at 30 Sep stays zero; pre-October items are brought in **on 1 Oct as an in-kind capital
  contribution** **[Q-3]**, posted as the one `kind = 'opening'` journal dated the books' first day,
  every credit on 3-1001 Modal pemilik (§5). Being dated 1 Oct, it is an October transaction, not a
  30 Sep balance. The previous release posts an opening only on/after 1 Jan 2027, so before then
  nothing can violate it.
- Pre-check (runbook P1): no journal is dated 2026-10-01..2026-11-30 (none can be, the floor was
  1 Dec), and no `kind='opening'` journal exists. The migration refuses to run otherwise (a `DO`
  block raising with counts, no rows).
- Backward compatible with the release before it (S4's code): that release already reads
  `books_start` from the table (S1) and already has the funding rules (S3/S4), so after a rollback it
  posts Oct-Nov with the same rules; only its reports still show the old trial-month wording.
- **Who runs it (verified in S5, 29 Nov 2026).** `accounting_books_guard` (0066) lets only the table
  **owner** change the row (`current_user` = `pg_class.relowner`); it does **not** special-case a
  superuser. Prod's migrator uses `env/migrator.env` (`remote-deploy.sh` prefers it over `admin.env`),
  whose `DATABASE_URL` is the Postgres container superuser `POSTGRES_USER` = `ammari`
  (`make-prod-env.sh`), copied from `admin.env` before R1 (`ops/app-role.ts`: "the OWNER role (today's
  DATABASE_URL user) keeps owning every table"). That login ran 0066, so it owns `accounting_books`
  and 0068's `UPDATE` passes. `migration-0068.test.ts` covers the three cases on a scratch database
  migrated the same way: the migrating login is the owner and a superuser, and the UPDATE passes;
  `ammari_app` is refused; a superuser that is **not** the owner is refused too. So the one condition
  for prod is that `migrator.env` keeps the same login that ran 0066; if it ever changed, 0068 fails
  inside the migrator's transaction and the deploy stops before any app container is touched (nothing
  half-applied). Before release B, the runbook's P1 can confirm it read-only:
  `select pg_get_userbyid(relowner) from pg_class where oid = 'accounting_books'::regclass` must print
  the user in `migrator.env`.
- **As built (S5):** the count runs after `journal_entries` is locked ACCESS EXCLUSIVE (its first
  `DROP CONSTRAINT`), so nothing can be inserted between the check and the move; it counts opening
  journals reversed or not (the new CHECK would refuse a 2027-01-01 one anyway). The migration also
  relaxes `tiktok_backfills_from_floor_check` to 1 Oct 2026 00:00 WIB (the TikTok history floor, §4.5).

### 3.4 0069 `record_attachments` (S7)

- Widen `private_files_purpose_check` with `legacy_purchase_proof` (proof of a legacy purchase;
  viewed with `inventory.view` + `finance.view_profit`, added with `supplier_payments.manage`, §8).
- **Purchase-document notas join** **[Q-15]**: target `purchase` (`purchase_id` FK), file purpose
  `purchase_invoice` as today. Backfill one row per existing `purchase_attachments` row, description
  = its `note` when that is 3-200 characters after `btrim`, else `Nota pembelian`; voided rows are
  copied voided (same triple). A PO keeps **min 0** (a PO exists before its nota arrives; the "min 1"
  of B8 is for money-out records), max 10. `purchase_attachments` stays and the previous release keeps
  writing it: an AFTER INSERT / AFTER UPDATE (void) trigger mirrors its rows into
  `record_attachments`, so both releases see the same notas.
- New table `record_attachments`:

  | Column | Rule |
  |---|---|
  | `id` uuid PK | |
  | `target_type` text | CHECK in (`business_expense`, `supplier_payment`, `legacy_purchase_fabric`, `legacy_purchase_accessory`, `journal_entry`, `purchase`) |
  | `business_expense_id`, `supplier_payment_id`, `fabric_stock_movement_id`, `accessory_movement_id`, `journal_entry_id`, `purchase_id` | nullable FKs (RESTRICT); CHECK exactly one non-null, agreeing with `target_type` |
  | `file_id` uuid NOT NULL UNIQUE, `file_purpose` text | composite FK to `private_files (id, purpose)`; CHECK the purpose fits the target (`expense_proof`, `payment_proof`, `legacy_purchase_proof`, `journal_attachment`, `purchase_invoice`) |
  | `description` text NOT NULL | CHECK `char_length(btrim(description)) between 3 and 200` |
  | `created_by_staff_user_id`, `created_at` | |
  | `description_updated_at`, `description_updated_by_staff_user_id` | nullable |
  | `voided_at`, `voided_by_staff_user_id`, `void_reason` | triple CHECK (0038 idiom), reason not blank, ≤ 500 |

  Indexes: one per target FK `(target_id, created_at)` partial `WHERE target_id IS NOT NULL`, plus the
  staff FKs.
- Triggers (hand-authored):
  - `record_attachments_guard_mutation`: DELETE refused; UPDATE allows only (a) the description pair
    while not voided, or (b) the void triple once. Everything else refused.
  - `record_attachments_guard_count` (BEFORE INSERT, and BEFORE UPDATE that voids): locks the parent
    row `FOR UPDATE` (serialises concurrent adds on one record; no check-then-write outside the lock),
    then refuses an 11th active attachment and refuses voiding the last active one ("Tambahkan
    lampiran pengganti dulu"; not for target `purchase`, which may go to 0). Manual journals: only
    `kind = 'manual'` and `kind = 'opening'` (the 1 Oct contribution, [Q-3]) may get attachments.
  - `record_attachments_ensure_first` (DEFERRABLE INITIALLY DEFERRED constraint trigger, AFTER INSERT
    on `business_expenses` and `supplier_payments`): at commit, if no attachment row holds the record's
    `proof_file_id`, insert one with description `Bukti bayar`. The new release always inserts its own
    attachment #1 for that file in the same transaction, so the trigger then does nothing; a rolled-back
    older release, which writes only `proof_file_id`, still gets its attachment row. This is what keeps
    "min 1" true for both releases without touching the old columns.
- Backfill (data, same migration): one row per existing `business_expenses.proof_file_id` and
  `supplier_payments.proof_file_id`, and per `journal_entries.attachment_file_id`, description
  `Bukti bayar`, `created_by` = the record's recorder, `created_at` = the record's `created_at`
  (B10); plus the `purchase_attachments` rows above. Legacy purchases have no files: nothing to
  backfill (§6.3).
- The old columns stay: `proof_file_id` stays NOT NULL and is written by the new release as
  attachment #1's file (it means "the first file", nothing more); `journal_entries.attachment_file_id`
  stays (new journals leave it NULL and use the table). A later contract step is not needed.
- Backward compatible: the older release never reads the table; the deferred trigger covers its
  expense and payment inserts, and the same ensure trigger on `journal_entries` (AFTER INSERT, when
  `attachment_file_id` is set) covers its single-file manual journals.
- **As built (S7, 30 Nov 2026):**
  - The four source tables are locked SHARE ROW EXCLUSIVE first; the backfill runs before the triggers
    exist, so a PO that already had more than 10 active notas keeps them (and takes no new one until it
    is under 10).
  - The description is stored trimmed (`description = btrim(description)`, 3-200). The DB refuses only a
    blank void reason (and > 500); the 3-500 minimum is app-side, so a mirrored `purchase_attachments`
    void (whose reason only had to be non-blank) is never refused.
  - The mirror runs **both ways**: a nota added or voided through `record_attachments` is also written to
    `purchase_attachments`, so a rolled-back release lists the same notas. A description edit is not
    mirrored (`purchase_attachments` is append-only).
  - `record_attachments_guard_count` returns early when the file already has a row (a BEFORE INSERT
    trigger fires even for `ON CONFLICT DO NOTHING`, which the mirror echo and `ensure_first` use), and
    refuses any isolation level but READ COMMITTED (0067 idiom). `ensure_first` on `journal_entries` is
    deferred too, so the new release's own attachment #1 (with its description) wins.
  - New journals with a file still set `attachment_file_id` to attachment #1's file (like `proof_file_id`),
    instead of leaving it NULL: a rollback then still shows it.

---

## 4. Posting engine

### 4.1 Books start from the database (S1, release A)

- `loadPostingContext` reads `accounting_books.books_start` (one row) instead of `POSTING_START_DATE`
  (the constant stays only as the test default). `checkPostingCompleteness`, the period close and the
  opening/zero check read the same value through one helper `getBooksStart(db)`.
- **Runner guards** (new, tested, part of release A so every later release can roll back onto them):
  1. An active journal whose `rule_version` is **higher** than the running rule's version is left
     alone (counted as `newer_rule` in `posting_runs`, never reversed). A rolled-back release can then
     never re-derive a newer release's journals with older rules.
  2. An active system journal dated before the books start is never reversed by a `none` outcome
     (counted as `before_books`). Moving the start later by mistake can then never unpost a month.
- No rule changes in S1, so nothing reposts.

### 4.2 "Dibayar dari" in the rules (S4)

| Rule | Today | New | Version |
|---|---|---|---|
| E1/E2 `business_expense` | Cr `cash.method.<method>`, platform_balance → M4 | Cr `paid_from.<paid_from>`; platform_balance → M4 unchanged; `paid_from` NULL and method not platform_balance → posting issue **`paid_from_missing`** (details: expense no., date) | 1 → **2** |
| P3/P4 `purchase_chain` | the payment's cash side by method | the payment's cash side by `paid_from`; NULL → `paid_from_missing`, which (like `receipt_value_missing`) holds the rest of that document's chain | 2 → **3** |
| R4 `production_chain` | by method | by `paid_from`; NULL → `paid_from_missing` (holds that payee's later steps) | 2 → **3** (also §4.4) |
| Legacy purchase | issue `legacy_raw_purchase` | new rule, §4.3 | new, v1 |
| Manual-order payment (`sales`, its payment event) | Dr `cash_account_code` | `received_into = 'owner_personal'` → Dr `received_into.owner_personal` (3-1002 Prive) **[Q-2]**; else unchanged | `SALES_RULE_VERSION` 1 → **2** |
| TikTok payout | Dr `cash.tiktok_payout` | a `tiktok_payout_destinations` row → Dr `received_into.owner_personal` (3-1002 Prive) **[Q-2]**; else unchanged | `TIKTOK_PAYOUT_RULE_VERSION` 1 → **2** |

- A line on 3-1001 or 3-1002 carries no `cash_account_code` dimension (it is not cash). Arus kas
  therefore shows owner-funded payments and money received into a personal account as no cash flow;
  a "Transaksi nonkas" note on the Arus kas page lists both totals (setoran modal dalam bentuk
  pembayaran langsung; prive dalam bentuk penerimaan ke rekening pribadi) **[Q-8]**, never as cash in
  and out.
- Manual-order money-in is part of the `sales` rule (`manualOrderMoneyIn`, `rules/manual-orders.ts`),
  so the bump re-derives every sales journal, marketplace ones included. On prod none exists yet (the
  same P1 pre-check); on dev it is reverse + repost inside open months, content-identical except the
  Prive rows.
- A change of `paid_from` changes the journal's content hash → the engine's normal reverse + repost,
  in the same (open) month. After the close the trigger refuses the change, so no correction ever
  lands in a later month for this.
- D-14 guard (`purchaseGuardViolations`) gains: a P3/P4/R4 cash side may be 3-1001 / the
  `paid_from.owner_personal` target; still never a 5-/6- account.
- Why no existing journal is wrongly reposted: the version bumps re-derive only journals of these
  three rules. On prod **none exists** (every expense and payment is dated before 1 Dec, and the
  engine has never posted before 1 Dec); pre-check P1 counts system journals per `source_type` and
  must print 0 before S4 deploys. On dev the reposts are reverse + repost inside open months, which is
  the intended effect. The same holds for the `sales` and TikTok payout bumps above. TikTok
  adjustments, refunds, fixed assets, A1/A2/P7 keep their versions.

### 4.3 Legacy purchases (S4)

New rule `legacy_raw_purchase` v1 (`rules/legacy-purchases.ts`), source types
`fabric_stock_movement` / `accessory_movement` (as today's issue key):

- Event `legacy_purchase`, dated **`purchased_at`** (the day the money left, A2) **[Q-9]**: Dr 1-1501
  Persediaan bahan kain (fabric) or 1-1502 Persediaan aksesoris / Cr `paid_from.<paid_from>` of its
  `legacy_purchase_funding` row, amount `value_amount` (the total paid). Memo: item name, supplier
  text. A legacy row whose funding row is missing → `paid_from_missing`.
- Event `void` on the `purchase_void` row, dated its `created_at` (Jakarta): the exact negation,
  posted only while the original is active (§2 void rule, `requiresActiveJournalFor`).
- Dated before the books start → `none` (nothing is posted before 1 Oct). Its stock, if still on hand
  on 30 Sep, is in the 1 Oct in-kind contribution instead (§5, [Q-3]).
- `raw_material_adjustment` stops emitting `legacy_purchase` keys (no two rules own one key); its
  adjustment output is unchanged, so it keeps v1.
- Rekonsiliasi check 1: legacy rows move from "tidak dijurnal" to journaled, compared on
  `purchased_at` (the ledger row's `created_at` can be a later day); the page shows the difference
  per row while the two dates fall in different months.
- No utang, no supplier dimension (free-text supplier only): it is a cash purchase.

### 4.4 Legacy production batches (S4) [Q-6]

A batch posted before 0025 (19 Oct) put finished goods into stock **at posting**
(`stock_movements ref_type='production_batch_item'`). Today that is the issue `legacy_batch_stock`,
which would block October. Decided (stock treated as received on the posting date),
`production_chain` v3: R1 as usual at `posted_at`, and the batch's at-posting stock movements
treated as its R2 (Dr 1-1504 / Cr 1-1503, their exact values),
same date; R3 then settles the rounding rest as usual (`received`). Its service lines are utang
2-1102/2-1103 until payments are recorded (the owner back-enters tailor payments made before
24 Oct, with "Dibayar dari").

### 4.5 Orders in Oct-Nov (S5, no rule change planned)

- Marketplace: TikTok orders since the connection are already synced; `TIKTOK_BACKFILL_FLOOR` moves to
  the books start (S5) so "Ambil riwayat" can fetch from 1 Oct. TikTok payouts of Oct-Nov that went
  to a personal account get the "Dicairkan ke rekening pribadi pemilik" override (Prive, [Q-2]).
  Shopee had no real orders in Oct-Nov and 7c is done (28 Nov): nothing to import or wait for
  [Q-14]; a Shopee withdrawal to a personal account, if any, is a manual journal Dr Prive / Cr Saldo
  Penjual Shopee.
- Manual orders without a payment record → `manual_payment_missing` → "Isi cara bayar". The picker
  gains a fourth choice **"Rekening pribadi pemilik (prive)"** (`received_into = 'owner_personal'`,
  [Q-2]); "Bank Ammari" is refused for a payment dated before 2026-10-09.
- **Cancelled test orders:** an order cancelled before it reached `to_ship` has no stock movement and
  no money, so it posts nothing. One cancelled **after** `to_ship` posts S1 and its exact negation S2;
  that zero-net pair is acceptable and there is **no test-order flag** [Q-5]. No rule change. A
  cancelled manual test order without a payment record that still raises `manual_payment_missing` is
  overridden with a reason ("Pesanan uji coba, tidak ada uang masuk") in Perlu dicek.

### 4.6 Dates, segments, PPh, year end (S5)

- `books.ts`: one official segment from `books_start`; `bookSegmentOf` → `before` | `official`;
  `resolveReportRange` starts no earlier than the books start; `crossesCutover` is only
  `before`/`official`. Trial constants and the "Desember uji coba" texts are removed.
- Period close (`periods.ts`, `period-rules.ts`): months close ascending **from October 2026**;
  October has no previous month to check; December 2026 closes normally. The D-23 deadline banner
  ("by the 10th") is not shown for October and November 2026 (A4). The completeness check (check 5)
  runs from the books start.
- PPh final: the Rp500 juta exemption counts **per tax year from 1 Jan** **[Q-4]**:
  `yearStart = year-01-01` (the `max(..., books_start)` clamp is dropped). Jan-Sep 2026 had no
  turnover and no journal exists before the books start, so 2026's YTD is Oct-Dec turnover either
  way; the 2026-10-01 tax row (0066) covers Oct-Dec. October and November post a PPh journal only when
  the amount is above 0 (never negative, as built).
- **Year-end 2026:** 2026 is a short first book year (Oct-Dec), closed 31 Dec 2026 **[Q-7]**: closing
  December 2026 posts the 2026 year-end closing (P&L → 3-2001 Saldo laba, Prive → 3-1001), as
  Session 11 does for an official December.
- Manual journals: earliest date = books start (message "Tanggal jurnal paling awal 1 Oktober 2026.").
- Statements: October 2026's Neraca comparative is zero ("Saldo awal 30 September 2026: nol"). The
  1 Oct in-kind contribution (`kind = 'opening'`, dated 2026-10-01) is reported as an October
  transaction: never in the 30 Sep comparative, shown in Perubahan ekuitas as "Setoran modal dalam
  bentuk barang", and in the Arus kas non-cash note.

---

## 5. Opening balance flow (S6)

**Before:** `/accounting/opening-balance` proposed lines as of 31 Dec 2026 (1-1501/1502/1504/1506
from the ledgers, 1-1503, 1-1505 from to-ship orders, utang/uang muka per supplier, 2-1201) plus typed
Kas/Bank, Saldo Penjual Shopee/TikTok (with the TikTok hint), Piutang Midtrans, Saldo Biteship, fixed
assets, plug 3-9001, posting from 1 Jan 2027; a manual-journal template closed 3-9001 into Modal pemilik.

**After** **[Q-3]**: the page becomes **"Saldo awal dan setoran modal barang"**:

1. States the decision: saldo awal per 30 September 2026 nol, pembukuan mulai 1 Oktober 2026;
   anything that existed before 1 Oct is booked on 1 Oct as setoran modal dalam bentuk barang
   (D-22 new text).
2. **Zero check (30 Sep)**: no journal before 2026-10-01 can exist (0056 floor). The page states
   that the 30 Sep balance is zero.
3. **Pre-October items (the contribution proposal)**: the same proposal queries, run with the
   cut-over = books start, list what the ledgers held at the end of 30 Sep 2026 at recorded cost:
   fabric 1-1501, accessories 1-1502, WIP 1-1503, finished goods 1-1504, 1-1506, each with its count,
   amount and a link to the source rows (legacy purchases, stock movements, batches dated before
   1 Oct). Typed lines, each with a description: tools and equipment bought before 1 Oct (at or above
   the fixed-asset threshold through the fixed-asset register, acquisition date 1 Oct, funded by
   Modal pemilik; below it, a line the accountant classifies), and any Biteship / marketplace / Kas
   balance on 30 Sep. Bank Ammari is never a line (opened 9 Oct).
4. **Post "Setoran modal barang 1 Oktober 2026"** (`accounting.manage`): one `kind = 'opening'` journal
   dated 2026-10-01, Dr each asset line / Cr 3-1001 Modal pemilik, needs ≥ 1 attachment (photo of the
   stock count, notas, the owner's list). Posted only when at least one line is non-zero; reversible
   with a reason like any manual journal while October is open. If nothing existed, nothing is posted
   and the page says so. October's Tutup buku shows "Barang sebelum 1 Oktober belum dibukukan" as a
   blocker while the proposal is non-zero and no contribution journal is active.
5. Removed: the 1-1505 / Saldo Penjual / TikTok hint inputs, the plug to 3-9001 and the template
   "Tutup Ekuitas saldo awal ke Modal pemilik". Kept: `proposeOpeningBalances` (now the proposal),
   the accounts 3-9001 (unused) and 1-1505 (still used by S1/S3), the
   `journal_entries_one_active_opening` index (one active contribution journal).
**As built (S6, 30 Nov 2026):**
- The contribution takes the **debit** proposals only (assets: 1-1501/1502/1503/1504/1505/1506, and
  supplier advances or claims 1-1601/1-1402). Every credit is 3-1001, so a **credit** proposal (utang,
  uang muka pelanggan, a refund owed, or a ledger below zero) is never part of it: the page lists those
  as "Tidak termasuk setoran modal" for the accountant (a manual journal if real). None is expected on
  prod (nothing was bought on credit or sold before 1 Oct); the e2e seed has one (a pre-October paid web
  order).
- A legacy purchase now counts on its `purchased_at` (as `legacy_raw_purchase` dates it, Q-9), and its
  `purchase_void` with it, instead of the ledger row's `created_at`. Before S6 a legacy row bought
  before 1 Oct but entered later fell in neither the proposal nor the books.
- Typed lines: debit only, a description of 3-200 characters each, an active asset account with a debit
  normal balance outside 1-12xx (no bank account, no accumulated depreciation), or an expense account
  (a small tool the accountant classifies). A fixed asset above the threshold is also registered in Aset
  tetap with acquisition date 1 Oct 2026 and no funding account (so the register posts no acquisition).
- Until S7: a written note (3-500 characters, stored as the 3-1001 line's memo and in the audit) is
  required; the single optional journal attachment stays. `TODO(S7)` markers in `opening-balance.ts`,
  the form and `month-review.ts` (legacy purchases without proof) say what S7 switches on.
- October's blocker is a close refusal (`PERIOD_MESSAGES.contributionPending`), checked under the
  October lock in `closePeriod`; it has no override. If a proposed item turns out not to exist, the way
  out is correcting its source record (e.g. voiding a wrong legacy purchase), which empties the proposal;
  confirming it at Rp 0 posts nothing and leaves October waiting. The review panel (`lib/accounting/month-review.ts`)
  shows it as its one "Menahan tutup buku" item; everything else there only warns. "Perlu dicek" gained
  `?issueMonth=` for the panel's links.
- Templates may name a mapping key (`paid_from.*`, `received_into.owner_personal`) and offer a choice;
  a manual journal on 1-1201 dated before 2026-10-09 is refused server-side (Q-12).

6. Biteship top-ups made in Oct-Nov: the "Top-up Biteship" template gains a "Dibayar dari" choice
   (Bank Ammari from 9 Oct only / Kas / Dana pribadi pemilik), filling the credit line from the same
   mapping keys. A "Penarikan saldo marketplace ke rekening pribadi" template (Dr 3-1002 Prive / Cr
   Saldo Penjual Shopee or TikTok) covers a withdrawal the TikTok override cannot reach ([Q-2]).

---

## 6. Attachments (S7 DB + app layer, S8/S9 UI)

### 6.1 Write paths (`apps/admin/src/lib/attachments/`)

- `processPrivateUpload` unchanged (sniff, compress, PDF check, 10 MB). One shared module:
  `addAttachment(tx, target, file, description, actor)`, `updateAttachmentDescription`,
  `voidAttachment(tx, id, reason, actor)`; each writes `audit_log` (`record_attachment` add /
  update_description / void, with target and description; never the file bytes).
- **Create a record with N files (1-10):** the 12 MB action body limit fits one file of 10 MB. So the
  form submits the record with attachment #1 (one transaction: parent lock, document number, file row,
  record, attachment row, audit; `proof_file_id` = this file), then each further file in its own
  "add attachment" call, one at a time, with a progress line per file. A file that fails stays in the
  form with its error and a retry; the record already exists with the files saved so far (≥ 1). The
  object-before-row order of purchase-payments.md §5.7 stays.
- **Add later** (B11): the detail view's "Tambah lampiran" (one file + description), any time, also on
  a voided record and in a closed month (attachments change no journal).
- **Void** with a reason (3-500 characters), never the last active one. **Edit description** while not
  voided.
- Duplicate warning: the existing `original_sha256` lookup also checks `record_attachments`.
- `findServablePrivateFile` joins `record_attachments` (any target) so every attachment is servable;
  the download name becomes `<record no>-lampiran-<n>.<ext>`.
- **As built (S7, 30 Nov 2026):** `apps/admin/src/lib/attachments/` = `rules.ts` (messages, description and
  reason rules, 1-10 / 0-10 count, `ATTACHMENT_MANAGE_PERMISSIONS` per target) and `records.ts`
  (`insertRecordAttachment(tx, ...)` for the create paths; `addAttachment`, `updateAttachmentDescription`,
  `voidAttachment` each in their own transaction, audited as `record_attachment` add / update_description
  / void; the void locks the record before the attachment, the same order as the trigger and the old nota
  void). Until S8/S9 add a description field, attachment #1 of a new expense or payment is "Bukti bayar",
  a manual journal's file "Lampiran jurnal", the 1 Oct contribution's file "Bukti setoran modal barang"
  (now required, S6's TODO). `n` in the download name counts the record's attachments, voided ones
  included, in the order added; a legacy purchase is named `pembelian-lama-<purchased_at>-lampiran-<n>`.
  A file not yet carrying its attachment row (inside the record's own transaction) is still found
  through the old single-file columns. The duplicate-proof warning over `record_attachments` is left to
  S8 (attachment #1 is the proof file, which the existing lookup already covers).

### 6.2 Validation (pure, TDD): 1-10 files at create; description `btrim` 3-200; reason 3-500; file
types/size as today. Messages (Indonesian, no em dash): "Lampiran wajib diisi, minimal 1 file.",
"Maksimal 10 lampiran per catatan.", "Keterangan lampiran 3 sampai 200 karakter.", "Alasan pembatalan
wajib diisi.", "Lampiran terakhir tidak bisa dibatalkan. Tambahkan lampiran pengganti dulu."

### 6.3 Legacy purchases and old manual journals

Legacy purchases have no files, so they start with 0 attachments: "min 1" cannot be true for them on
day one. They are listed in the October/November review ("Pembelian lama tanpa lampiran") and get
attachments through "Tambah lampiran". Missing attachments **only warn at month close, never block
it** **[Q-11]**. Manual journals created before S7 without a file stay without (shown "Tanpa
lampiran"); every new manual journal needs ≥ 1. Purchase-document notas: 0-10 per PO, the same
uploader and description rules [Q-15].

---

## 7. UI (S3 Dibayar dari, S8/S9 attachments; Indonesian, phone first, no em dash, no browser dialogs)

### 7.1 "Dibayar dari"

- Field on: Catat biaya (Biaya and Iklan), Catat pembayaran (PO and production batch), and the legacy
  purchase detail. Radio group, required, **no preselection**: "Bank Ammari", "Kas", "Dana pribadi
  pemilik (setoran modal)". For a date before 1 Dec 2026 a hint says "Pembelian dan biaya Oktober dan
  November biasanya dibayar dari dana pribadi pemilik." Hidden when the method is "Saldo marketplace"
  (expenses only). For a date before 9 Oct 2026, "Bank Ammari" is disabled with the hint "Rekening
  Bank Ammari baru dibuka 9 Oktober 2026." [Q-12]. Any method goes with any source [Q-10]; an
  unusual combination (Kas with Transfer/Kartu, Bank Ammari with Tunai) shows a warning line under
  the field ("Metode dan sumber dana jarang dipakai bersama. Periksa lagi.") and never blocks saving.
- Manual-order "Isi cara bayar": a fourth choice "Rekening pribadi pemilik (prive)" [Q-2], same
  Bank Ammari date rule. TikTok Keuangan (`/settings/integrations/tiktok/finance`): per payout
  "Dicairkan ke rekening pribadi pemilik" with "Batalkan" while the month is open, audited.
- Detail views show "Dibayar dari" with "Ubah" while the record's month is open and not voided; a
  closed month shows "Bulan sudah ditutup" instead. The change is audited
  (`update_paid_from`, before/after).
- Lists (`/expenses`, `/ads`, payments on the purchase and batch pages, `/purchases/legacy`): a
  "Dibayar dari" column on the desktop table (`TableContainer`, 1280) and a line on each card
  (`CardList`, 390); "Default, belum diperiksa" for backfilled rows; a filter "Dibayar dari" on the
  expense lists. e2e at 390 and 1280 for every list touched (CLAUDE.md rule).

### 7.2 Multi-attachment uploader (`packages/ui` or `apps/admin/src/components/attachments/`)

- Rows of: file picker (camera or gallery; `accept` as today), thumbnail or PDF icon, size, required
  description input (counter 3-200), remove-before-save. "Tambah file" up to 10. Client downscale as
  today. Upload progress per file after submit; failed files keep their error and "Coba lagi".
- Detail view: "Lampiran (n)" list: number, description, file name, date, uploader; open in a new tab
  through `/api/private-files/<id>`; "Ubah keterangan"; "Batalkan" opens an in-page sheet asking for
  the reason (never `window.confirm`); voided ones collapsed under "Dibatalkan (n)" with reason, who
  and when.
- Lists show a paperclip count ("3 lampiran") on cards and in the table.
- Applied to: expense and ad forms/detail (S8); PO payments, batch payments, legacy purchase detail,
  manual journal form/detail, and the PO's nota section on `/purchases/[id]` (S9, replacing today's
  single-file nota upload, [Q-15]).
- **As built (S8, 30 Nov 2026):** `apps/admin/src/components/attachments/`: `AttachmentDraftList` (the
  uploader; `maxFiles={1}` for "Tambah lampiran"), `AttachmentList` (the detail section),
  `AttachmentCountLink` (the lists' paperclip). There was no expense detail view, so S8 added
  `/expenses/[id]` and `/ads/[id]` (a record opened under the other menu redirects); the count links
  there and replaces the lists' "Bukti" column, since attachment #1 may now be voided. With one active
  attachment left, "Batalkan" is not offered and the reason is shown instead. Describe and void are one
  pair of actions (`components/attachments/actions.ts`) that take only the attachment id and check the
  keys of the stored row's record type; each record type has its own add action that fixes the type
  (`addExpenseAttachmentAction`; S9 adds the rest with `lib/attachments/add-upload.ts`). The
  duplicate-proof warning (`lib/attachments/duplicates.ts`) reads every active attachment of a record
  not voided, for expense and payment forms, and names only records whose files the viewer may open.
- **As built (S9, 30 Nov 2026):** the save-then-send-each-file flow moved from the expense form into
  `components/attachments/use-attachment-uploads.ts` + `record-attachment-drafts.tsx`, used by the
  expense, payment and manual journal forms. New detail pages `/purchases/payments/[id]`,
  `/production/payments/[id]` (the other menu redirects) and `/accounting/journal/[id]` (manual and
  opening journals; read-only without `accounting.manage`); the lists' count links there and replaces
  "Bukti" / "Lihat lampiran". A legacy purchase's section is on `/purchases/[id]` (shown with
  `finance.view_profit`). Each record type's add action fixes the type on the server
  (`addSupplierPaymentAttachmentAction`, `addPurchaseNotaAction`, `addLegacyPurchaseAttachmentAction`
  with the type read from the stored row, `addJournalAttachmentAction`). "Catat pembayaran" stays
  mounted once nothing is left to pay, so the save's revalidation cannot drop files still uploading.
  `postManualJournal` refuses a journal without a file. The PO nota write paths over
  `purchase_attachments` (`attachPurchaseInvoice`, `voidPurchaseAttachment`) are removed; 0069's mirror
  keeps that table filled, and the `purchase_attachment` audit labels stay for old rows. Activity log
  search and links now cover `record_attachment`. `@ammari/ui` `Dialog` reopens itself if the browser
  closes it while loading. **Not changed:** the Saldo awal form still takes one file with the
  description "Bukti setoran modal barang" (not in the S9 row; more files and the description are
  managed on the journal's page).

### 7.3 Tutup buku: October and November review (S6)

Per month, before "Tutup bulan": open posting issues (link to Perlu dicek filtered by month), check 5
gaps, the pre-October contribution (October: blocker while the proposal is non-zero and not posted,
§5), "Dibayar dari: default belum diperiksa" count with a link to the filtered lists, legacy
purchases without attachments, manual orders without payment record, TikTok payouts of the month
(to confirm which went to a personal account), and a link to the §15 checklist. Blocking stays as
today (issues need an override reason; gaps block); the new lists are warnings only, never blockers
[Q-11]. October closes only once the owner says the back-entry is complete (Q-13).

---

## 8. Permissions (no new keys)

| Action | Key(s) |
|---|---|
| Pick/change "Dibayar dari" on an expense or ad | `ads_expenses.manage` (as recording it) |
| On a PO or batch payment | `supplier_payments.manage` |
| On a legacy purchase | `supplier_payments.manage` + `inventory.view` (page) |
| "Rekening pribadi pemilik" on a manual-order payment | the key that records the payment today ("Isi cara bayar") |
| TikTok payout "Dicairkan ke rekening pribadi pemilik" | `accounting.manage` |
| Post "Setoran modal barang 1 Oktober 2026" | `accounting.manage` |
| PO notas (add / describe / void) | the key that manages PO attachments today |
| Add / describe / void attachments | the same key as the record; manual journals `accounting.manage` |
| View attachments | `PRIVATE_FILE_VIEW_PERMISSIONS` per purpose, unchanged; `legacy_purchase_proof` = `inventory.view` + `finance.view_profit` |
| Saldo awal page, October/November review | `accounting.view`; closing `accounting.close` (unchanged) |

All checked on the server in every action and route (CLAUDE.md), never only by hiding UI.

---

## 9. Rollback safety (why two releases)

The danger: a release whose posting start is 1 Dec, running against a database that already holds
Oct-Nov journals, sees every Oct-Nov event as `none` and **reverses all of them**, into the first open
month if October is closed. Likewise an older rule version would re-derive a newer one's journals.

- Release **A** (S1) changes no behaviour but reads the start from the database and adds both runner
  guards (§4.1). It must be **deployed to prod and left running** before release B.
- From release B on, a rollback goes to A or later only. Runbook rule: **never roll back prod below
  release A** once 0068 is applied (the "Deploy (prod)" rollback `sha` must be at or after A's). A
  rollback to any release from A on reads `books_start = 2026-10-01` and cannot touch journals with a
  newer rule version.
- Releases S2/S3/S4 (funding) land before B, so Oct-Nov is posted only once the funding rules exist.

---

## 10. accounting-decisions.md updates (S10, docs only)

- **D-22, rewritten:** "Pembukuan resmi mulai **1 Oktober 2026**, saldo awal per 30 September 2026
  **nol** (NIB terbit 2 Oktober 2026). Tidak ada bulan uji coba. Semua transaksi Oktober dan November
  dibukukan otomatis seperti bulan lain; pembelian lama tanpa catatan pembayaran dianggap lunas pada
  tanggal belinya. Tidak dipilih: mulai 1 Januari 2027 dengan Desember 2026 sebagai bulan uji coba
  (keputusan 26 November 2026, diganti 29 November 2026)." Plus [Q-3]: "Barang, peralatan dan saldo
  yang sudah ada sebelum 1 Oktober 2026 dibukukan pada 1 Oktober 2026 sebagai setoran modal dalam
  bentuk barang (Cr Modal pemilik), sebesar harga perolehan yang tercatat." And [Q-7]: "Tahun buku
  pertama 2026 adalah tahun buku pendek (Oktober sampai Desember), ditutup 31 Desember 2026."
- **D-23, added paragraph:** "Oktober dan November 2026 ditutup segera setelah diperiksa (aturan
  tanggal 10 tidak berlaku untuk dua bulan yang sudah lewat ini). Bulan ditutup berurutan mulai
  Oktober 2026."
- **D-17, note:** "Sebagian diganti Keputusan 26: staf memilih sumber dana (tiga pilihan tetap), bukan
  rekening bebas." Plus the policy note [Q-12]: "Rekening Bank Ammari (akun 1-1201, dibuka 9 Oktober
  2026) atas nama Muhammad Tangguh Riyadi, suami pemilik; wajib pajaknya Ajeng. Rekening ini dipakai
  khusus untuk usaha." (Decided final by the owner, 29 Nov 2026.)
- **D-20, note** [Q-4]: "Batas omzet Rp500 juta dihitung per tahun pajak mulai 1 Januari 2026. Januari
  sampai September 2026 tidak ada omzet."
- **New D-26 "Sumber dana pembayaran (Dibayar dari)":** every expense, ad, PO payment, production
  payment and legacy purchase records Bank Ammari (→ 1-1201 Bank Ammari, only from 9 October 2026),
  Kas (→ Kas tunai) or Dana pribadi pemilik (→ Cr 3-1001 Modal pemilik, setoran modal, not a loan
  [Q-1]). The owner in the books is Ajeng; money her husband spends on the business counts as paid
  in on her behalf. Oct-Nov records default to Dana pribadi pemilik, changeable until the month is
  closed; from 1 December 2026 the choice is required and never defaulted. Method and source need
  not match; unusual combinations warn [Q-10]. Money **received** into a personal account
  (manual-order payments, marketplace withdrawals, TikTok payouts) is Prive (Dr 3-1002) [Q-2].
  Owner-paid costs and Prive receipts appear in Arus kas as a non-cash note [Q-8]. Tidak dipilih:
  one default for all records; a clearing account the accountant moves; Pinjaman dari pemilik.
- **New D-27 (proposed) "Bukti transaksi":** 1-10 attachments with a description per money-out record
  (0-10 per PO nota section); never deleted, voided with a reason; legacy purchases without one warn
  at close, never block [Q-11]. (A documentation rule.)
- D-22 or D-26 also records [Q-5] (zero-net cancelled test orders accepted, no flag), [Q-6] (legacy
  batches received on their posting date) and [Q-9] (legacy purchases dated by purchase date).
- accounting.md: §5.4 and §13 point here; §11 index rows D-22, D-23, D-26, D-27.

**As built (S10, 30 Nov 2026):** accounting-decisions.md updated as listed above. D-27 is marked decided
(not "proposed": B7-B11 and Q-11 are the owner's final decisions), and Q-5, Q-6 and Q-9 are recorded
under D-22. A D-25 note records the owner's account additions made in prod on 30 Nov 2026: 6-2601 Beban
riset & pengembangan produk and 6-2701 Beban perlengkapan kantor & ATK (both under 6-2000), and 6-2100,
created by mistake and deactivated (also noted in accounting.md §3). accounting.md: pointers at the top,
§3, §5.4, §11 (rows D-17, D-20, D-22, D-23, D-26, D-27) and §13. SPEC §5.4 updated. The P1 queries are
written out in §11. No code changed.

---

## 11. Prod runbook (owner runs; dev first, then prod; nothing here is run by an agent)

**P0. Backup.** `deploy-prod/go-live-check.sh` (backup fresh), then a manual `pg-backup.sh` run and
`deploy-prod/restore-drill-local.sh` on that dump, before each of releases A, the funding release and B.

**P1. Read-only pre-checks** (psql on prod, print counts only, never rows; the exact queries follow
this list):
- system journals per `source_type` and `kind` (expect 0 system journals before S4 deploys);
- manual journals dated ≥ 2026-12-01 (P2) and any `kind='opening'` journal (expect 0);
- per source table: rows dated before 2026-10-01 (purchases, legacy rows, receipts, stock movements,
  batches, payments, expenses, orders reaching `to_ship`); non-zero → they go into the 1 Oct in-kind
  contribution (§5, [Q-3]);
- legacy purchase rows (count, Σ value) and legacy batches (`legacy_batch_stock`);
- expenses and payments dated ≥ 2026-12-01 (they stay NULL until picked; since sessions start after
  8 Dec, December records made before S3 ships will be in this count);
- expenses, payments and manual-order payments on 1-1201 / method transfer dated before 2026-10-09
  (expect 0; the backfill sets `owner_personal` anyway, but a manual-order payment on 1-1201 before
  that date must be corrected);
- manual orders Oct-Nov without a payment record; TikTok payouts Oct-Nov (count, Σ).

**P1 queries (written in S10, 30 Nov 2026).** All read-only: the whole script runs in one `READ ONLY`
transaction and ends in `rollback`; it prints counts, sums, statuses, the books start and the table
owner, never rows. Checked on 30 Nov 2026 against an empty scratch database migrated to 0069 (names
and types only, no data). Save the block as `p1.sql` on the Mac and run it over ssh stdin:

`ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121 'cd /opt/ammari-prod && docker compose exec -T db sh -c '"'"'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'"'"'' < p1.sql`

Query 0 needs release A (0066); the others read only tables and columns that predate it.

```sql
begin transaction read only;

\echo '== 0. books start and owner of accounting_books (the owner must be the user in migrator.env)'
select books_start, (select pg_get_userbyid(relowner) from pg_class where oid = 'accounting_books'::regclass) as owner
from accounting_books where id = 1;

\echo '== 1. journals per kind and source_type: total, active'
select kind, coalesce(source_type, '-') as source_type, count(*) as total,
       count(*) filter (where reversed_by_entry_id is null) as not_reversed
from journal_entries group by 1, 2 order by 1, 2;

\echo '== 2. blockers for 0068, and practice journals (P2)'
select count(*) filter (where entry_date between '2026-10-01' and '2026-11-30') as journals_oct_nov,
       count(*) filter (where kind = 'opening') as opening_journals,
       count(*) filter (where kind = 'manual' and entry_date >= '2026-12-01' and reversed_by_entry_id is null) as manual_from_dec_not_reversed
from journal_entries;

\echo '== 3. rows dated before 2026-10-01 (Jakarta)'
select 'purchases' as source, count(*) from purchases where ordered_at < '2026-10-01'
union all select 'legacy_raw_purchases', count(*) from (
  select purchased_at from fabric_stock_movements where type = 'purchase' and ref_type <> 'goods_receipt'
  union all select purchased_at from accessory_movements where type = 'purchase' and ref_type <> 'goods_receipt') l
  where purchased_at < '2026-10-01'
union all select 'goods_receipts', count(*) from goods_receipts where received_at < '2026-10-01'
union all select 'stock_movements', count(*) from stock_movements where created_at < timestamptz '2026-10-01 00:00+07'
union all select 'fabric_stock_movements', count(*) from fabric_stock_movements where created_at < timestamptz '2026-10-01 00:00+07'
union all select 'accessory_movements', count(*) from accessory_movements where created_at < timestamptz '2026-10-01 00:00+07'
union all select 'defect_movements', count(*) from defect_movements where created_at < timestamptz '2026-10-01 00:00+07'
union all select 'posted_batches', count(*) from production_batches where posted_at < timestamptz '2026-10-01 00:00+07'
union all select 'supplier_payments', count(*) from supplier_payments where paid_at < '2026-10-01'
union all select 'business_expenses', count(*) from business_expenses where expense_date < '2026-10-01'
union all select 'orders_stock_out', count(distinct i.order_id) from stock_movements m
  join order_items i on i.id::text = m.ref_id
  where m.type = 'sale' and m.ref_type = 'order_item' and m.created_at < timestamptz '2026-10-01 00:00+07';

\echo '== 4a. legacy raw purchases: rows, voided, value of the rows not voided'
select material, count(*) as total, count(voided_at) as voided,
       coalesce(sum(value_amount) filter (where voided_at is null), 0) as active_value
from (
  select 'fabric' as material, value_amount, voided_at from fabric_stock_movements where type = 'purchase' and ref_type <> 'goods_receipt'
  union all select 'accessory', value_amount, voided_at from accessory_movements where type = 'purchase' and ref_type <> 'goods_receipt') l
group by material order by material;

\echo '== 4b. legacy batches (finished goods stocked at posting)'
select count(distinct i.production_batch_id) as legacy_batches
from stock_movements m join production_batch_items i on i.id::text = m.ref_id
where m.type = 'production' and m.ref_type = 'production_batch_item';

\echo '== 5. money-out records dated from 2026-12-01, not voided (paid_from stays NULL until picked)'
select 'business_expenses' as source, count(*) from business_expenses
  where expense_date >= '2026-12-01' and voided_at is null and method <> 'platform_balance'
union all select 'supplier_payments', count(*) from supplier_payments where paid_at >= '2026-12-01' and voided_at is null;

\echo '== 6. dated before 2026-10-09 on the bank account or a bank method (Bank Ammari did not exist)'
select 'expenses_transfer_or_card' as source, count(*) from business_expenses
  where expense_date < '2026-10-09' and method in ('transfer', 'card') and voided_at is null
union all select 'supplier_payments_transfer', count(*) from supplier_payments
  where paid_at < '2026-10-09' and method = 'transfer' and voided_at is null
union all select 'manual_order_payments_on_1_1201', count(*) from order_manual_payments
  where paid_on < '2026-10-09' and cash_account_code = '1-1201';

\echo '== 7a. manual orders of Oct-Nov without a payment record'
select (o.status = 'cancelled') as cancelled, count(*)
from orders o
where o.payment_status is null and o.channel_id not in ('shopee', 'tiktok')
  and o.order_date >= timestamptz '2026-10-01 00:00+07' and o.order_date < timestamptz '2026-12-01 00:00+07'
  and not exists (select 1 from order_manual_payments p where p.order_id = o.id)
group by 1 order by 1;

\echo '== 7b. TikTok payouts paid in Oct-Nov, per status'
select coalesce(status, '-') as status, count(*), coalesce(sum(amount), 0) as total_amount
from tiktok_payouts
where paid_time >= timestamptz '2026-10-01 00:00+07' and paid_time < timestamptz '2026-12-01 00:00+07'
group by 1 order by 1;

rollback;
```

How to read it. "Before release B" means before 0068 was applied; on a database that already has
release B and a posting run, sections 1 and 2 show journals, and that is expected.

| Query | Expect | If not |
|---|---|---|
| 0 | before B: `2026-12-01`; after B: `2026-10-01`. `owner` = the user in `migrator.env` | another owner: 0068 would fail and the deploy stops (§3.3) |
| 1 | before the funding release (S4): no row with `kind = 'system'` | stop: S4's version bumps would repost them (§4.2) |
| 2 | before B: `journals_oct_nov` 0 and `opening_journals` 0 (0068 refuses otherwise) | reverse or remove them first; `manual_from_dec_not_reversed` > 0 is P2 |
| 3 | any number | non-zero stock or money goes into the 1 Oct contribution (§5) |
| 4a, 4b | any number | they post through §4.3 and §4.4; check the totals against the owner's own records |
| 5 | any number | each stays "Belum dipilih" until picked (§15 #14) |
| 6 | 0 in all three | the two method counts are covered by the backfill (`owner_personal`); a manual-order payment on 1-1201 must be corrected |
| 7a, 7b | any number | work list for §15 #5, #6 and #7 |

**P2. Practice journals.** Any manual journal dated in December 2026 made "for practice" becomes
official: reverse each one (Jurnal umum, "Balik jurnal", reason "Latihan sebelum buku resmi") before
release B.

**P3. Deploy, in order** (all from 8 Dec 2026, after the launch [Q-14]): release A (0066) → release
with 0067 + "Dibayar dari" / Prive UI + rules (S2-S4) → release B (0068, S5/S6). Each through the normal flow (dev push, check; fast-forward `main`,
"Deploy (prod)"). Attachments (0069, S7-S9) may follow at any time after A. Never roll prod back below
release A after 0068 (§9).

**P4. After release B:** Akuntansi → "Posting sekarang"; wait for the cron line
(`/api/internal/accounting/posting -> 200`).

**P5. Back-entry (owner, by hand [Q-13]):** work through the checklist in **§15** "Data yang perlu
diinput pemilik", in its order. Nothing waits on Shopee (no real Oct-Nov orders; 7c done 28 Nov).

**P5a. Pre-October items:** Akuntansi → Saldo awal: review the proposal, add typed lines (tools,
balances), attach the evidence, post "Setoran modal barang 1 Oktober 2026" if anything is non-zero
([Q-3]).

**P6. Review October** in Akuntansi → Perlu dicek (filter October), Tutup buku (October review list),
Rekonsiliasi checks 1-5 for 31 Oct; fix "Dibayar dari" where the default is wrong (only while October
is open); run posting again; Neraca saldo October balanced; the accountant reviews Laba rugi and
Neraca for October.

**P7. Close October** (Tutup buku, `accounting.close`) once the owner confirms the §15 checklist is
complete for October: PPh proposal shown (expected 0: far below Rp500 juta YTD), close. October and
November close in December 2026 (or early January), as soon as each is reviewed [Q-14].
**P8. Review and close November** the same way. **P9.** December 2026 then closes normally by
10 January 2027 and posts the 2026 year-end closing (short first book year, [Q-7]).

**Rollback notes:** a wrong "Dibayar dari" found after a close needs a reopen (owner/accountant,
written reason), the change, a re-close; reopen newest month first (as today).

---

## 12. Risks

- **Rollback below release A** would reverse Oct-Nov (§9). Mitigation: the two-release order and the
  runbook rule; the guards are tested in S1.
- **October's data is incomplete by construction** (§1.3): expenses before 27 Oct and payments before
  24 Oct were never recorded; utang from legacy batches stays open until tailor payments are
  back-entered. The books are only as complete as the back-entry. The review lists make the gaps
  visible; nothing is guessed.
- **Pre-October records** (seed or real) would make inventory go negative or reconciliation never tie
  if left out. They go into the 1 Oct in-kind contribution (§5, [Q-3]); October's close blocks until
  it is posted. Risk left: recorded cost of old stock may be incomplete (finished-goods adjustments
  before 9 Oct were valued 0, §1.3); the owner's list and the accountant decide the value.
- **Money in to a personal account** is Prive ([Q-2]), but only if the owner marks each such
  payment and payout. One missed stays on Bank/Saldo Penjual and Rekonsiliasi will not tie to the
  bank statement; the §15 checklist and the review's TikTok payout list are the mitigation.
- **Business account in the husband's name** (1-1201, opened 9 Oct): decided final by the owner
  (D-17 note). Should it ever change, only the policy note changes; the postings do not.
- **Launch freeze:** sessions start after the launch, from 8 Dec 2026 [Q-14], so no write path changes
  before it. December records entered before S3 ships stay `paid_from` NULL (issue, filled later);
  that is the intended "never default", and the §15 checklist includes filling them.
- **Uploads:** 10 files × 10 MB cannot go in one request; sequential uploads can leave a record with
  fewer files than chosen. The UI keeps the failed ones for retry; min 1 is guaranteed by the first
  transaction.
- **Trigger changes on append-only tables** (0067): the new function must allow exactly the paid_from
  triple and nothing else; the migration test tries every other column.
- **PPh 2026 exemption:** counted per tax year from 1 Jan 2026; Jan-Sep had no turnover ([Q-4],
  final), so no risk left.

---

## 13. Sessions (each one commit, TDD where it touches money, `/plan` approval first)

Models: **Opus** for DB, migrations, engine and money; **Sonnet** for pure UI. Reviewers at
`/code-review`: `typescript-reviewer` always; `database-reviewer` for migrations and queries;
`react-reviewer` for `.tsx`; `security-reviewer` for uploads, file serving and permission checks;
`silent-failure-hunter` where an issue could be swallowed (posting, uploads).

| # | Model | Scope | Tests (written first) | Reviewers |
|---|---|---|---|---|
| S1 | Opus | **Release A.** 0066 (`accounting_books` = 2026-12-01, floor CHECK 2026-10-01, tax row 2026-10-01); `getBooksStart`; runner reads it; guards `newer_rule` and `before_books`. No rule change. | migration-0066 (row, guard trigger refuses app role, idempotent tax copy keeps an edited value); runner: higher rule_version untouched; journal before start not reversed; run twice no-op; completeness uses the DB start. | database, typescript, silent-failure |
| S2 | Opus | 0067: `paid_from` columns + `legacy_purchase_funding`, the one platform_balance CHECK (no other pairing), Bank Ammari date floor (2026-10-09) in the triggers, `prevent_money_out_mutation`, open-month rule, backfill, rename 1-1201 to "Bank Ammari", `order_manual_payments.received_into`, `tiktok_payout_destinations`, mapping keys (`paid_from.*`, `received_into.owner_personal` → 3-1002) + guard family. Schema constants, no UI. | migration-0067: backfill counts by date; Dec rows stay NULL; every non-paid_from column still refused; change refused in a closed month and on a voided row; NULL→value allowed on voided; `bank` refused before 2026-10-09 (expense, payment, legacy, manual-order on 1-1201) and accepted on 10-09; any method with any source accepted except platform_balance; rename skips an edited name; mapping guard refuses 1-15xx and a non-equity owner/Prive target. | database, typescript |
| S3 | Sonnet | "Dibayar dari" UI on expense/ad forms, payment forms, legacy purchase detail; Bank Ammari disabled before 9 Oct; unusual-combination warning; "Ubah" while open (server action, audited); list columns and filter; manual-order "Rekening pribadi pemilik (prive)"; TikTok payout override on Keuangan. | unit: input validation, date floor, warning matrix; e2e: record an expense and a PO payment with each source, Bank Ammari refused on 8 Oct, change it, closed month refuses; manual-order payment to Prive; payout override set and removed; lists at 390 and 1280. | react, typescript, security |
| S4 | Opus | Engine: E1/E2 v2, `purchase_chain` v3, `production_chain` v3 (paid_from + legacy batches), `legacy_raw_purchase` v1 rule and loader, `paid_from_missing`, `sales` v2 (manual-order money-in to Prive), TikTok payout v2 (override to Prive), D-14 guard update, Rekonsiliasi check 1 on `purchased_at`, Arus kas non-cash note (owner-paid and Prive). | unit per rule (each source → account, NULL → issue, owner → 3-1001 and Prive → 3-1002 without cash dimension, change → reverse + repost, void negation, legacy batch R1+R2+R3, cancelled-after-to_ship pair nets zero); DB: through real write paths; guard test; prod-shaped fixture with no journals reposts nothing. | database, typescript, silent-failure |
| S5 | Opus | **Release B.** 0068 (books_start = 2026-10-01, drop trial CHECK, opening CHECK = 2026-10-01); books.ts one segment; period order from October, no deadline banner for Oct/Nov, PPh year start = 1 Jan of the tax year, year-end 2026 (short first year); manual journal floor; statements comparatives and the 1 Oct contribution as an October transaction; TikTok backfill floor; remove trial texts. | migration-0068 refuses with Oct-Nov journals present; close October then November in order, November before October refused; PPh from the 2026-10-01 row with YTD from 1 Jan; Dec 2026 closes and posts year_close 2026; report ranges; e2e Tutup buku and Neraca at 390/1280. | database, typescript, react |
| S6 | Opus | Saldo awal page → 30 Sep zero statement + pre-October contribution proposal and its post action (`kind='opening'`, 2026-10-01, Cr 3-1001, ≥ 1 attachment); October blocker while unposted; remove hints/3-9001 template; Biteship top-up template with "Dibayar dari" (Bank from 9 Oct); "Penarikan saldo marketplace ke rekening pribadi" template; October/November review panel on Tutup buku (warnings only, link to §15). | proposal is empty on a clean fixture and lists a pre-October legacy row at cost; posting it balances and credits only 3-1001; second active contribution refused; October close blocked until posted; template lines per source; e2e Saldo awal and review panel at 390/1280. | database, typescript, react |
| S7 | Opus | 0069 `record_attachments` + purpose widen + triggers + backfill (proofs and `purchase_attachments`) + mirror trigger from `purchase_attachments`; `lib/attachments` (add, describe, void, audit); create-with-first-file in the expense and payment write paths; `findServablePrivateFile` join. | migration-0069: backfill one row per proof, "Bukti bayar"; one row per PO nota (note or "Nota pembelian", voided copied); old-release nota insert and void mirrored; PO may void its last nota; 11th refused; last void refused on a money-out record; concurrent adds serialise; old-release insert gets its row at commit; description 2/201 chars refused; route serves an attachment, 403 per purpose, orphan 404. | database, typescript, security |
| S8 | Sonnet | Uploader component + expense/ad forms and detail (add, describe, void with reason sheet, voided collapsed), paperclip counts in lists. | unit: client validation; e2e: create with 3 files, add a 4th, void one with reason, last cannot be voided; lists at 390/1280. | react, typescript, security |
| S9 | Sonnet | Same UI on PO payments, batch payments, legacy purchases, manual journals (new journals need ≥ 1), and the PO nota section on `/purchases/[id]` (0-10, descriptions). | e2e per surface at 390/1280; manual journal without a file refused; PO nota added with a description, last one voidable. | react, typescript, security |
| S10 | Sonnet | Docs: accounting-decisions.md (D-22, D-23, D-17 note incl. the husband's-name account, D-20 note, D-26, D-27, Q-5/6/9 records), accounting.md §5.4/§11/§13 pointers, SPEC §5.4, runbook queries. | none (docs) | typescript (links) |

Order (sessions start after the launch, from 8 Dec 2026 [Q-14]): S1 (deploy A to prod) → S2 → S3 + S4
(deploy together) → S5 + S6 (deploy B) → runbook P4-P8. S7-S9 can run any time after S1, in parallel
with the accounting work. Nothing waits on the accountant (Q-1 to Q-9 are final) or on Shopee.
Every session reads its migration file before committing; the human commits and pushes.

---

## 14. Questions (all answered by the owner, 29 Nov 2026)

All are final: Q-10 to Q-15 are owner decisions, and on 29 Nov 2026 the owner also decided Q-1 to
Q-9 and the bank account note as final (the accountant will not sign off separately). Each question
is kept as asked, with its answer below it.

**Accounting treatment** (first asked of the accountant; decided final by the owner, 29 Nov 2026)

- **Q-1** "Dana pribadi pemilik": credit 3-1001 Modal pemilik directly, a separate equity
  sub-account, or 2-2201 Pinjaman dari pemilik? Which person is "pemilik" in the books?
  **Answered:** 3-1001 Modal pemilik, an equity contribution, not a loan. The owner in the books is
  **Ajeng** (the taxpayer); money the husband spends counts as paid in on her behalf. (§3.2, D-26)
- **Q-2** Money received into the owner's personal account in Oct-Nov: book as Prive?
  **Answered:** yes, Prive (Dr 3-1002) for manual-order payments, marketplace withdrawals and TikTok
  payouts received into a personal account. (§3.2, §4.2, §4.5, §7.1)
- **Q-3** Anything that existed on 30 Sep 2026: keep the opening at zero, or bring it in on 1 Oct as
  an in-kind capital contribution? **Answered:** the opening at 30 Sep stays zero; stock, tools and
  balances that existed before 1 Oct are booked **on 1 Oct as an in-kind capital contribution**
  (Cr Modal pemilik). (§3.3, §5)
- **Q-4** PPh final 2026: is the Rp500 juta exemption measured from 1 Jan 2026 or 1 Oct 2026? Any
  Jan-Sep turnover? **Answered:** per tax year, from **1 Jan 2026**; Jan-Sep 2026 had no turnover.
  (§3.1, §4.6, D-20)
- **Q-5** Test orders cancelled after stock left: zero-net S1/S2 pair acceptable? How are they
  recognised? **Answered:** the zero-net pair is acceptable; **no test-order flag**. (§4.5)
- **Q-6** Batches posted before 19 Oct: treat that stock as received on the posting date?
  **Answered:** yes. (§4.4)
- **Q-7** 2026 a short first book year (Oct-Dec), closed into Saldo laba on 31 Dec 2026?
  **Answered:** yes, closed 31 Dec 2026. (§4.6, D-22)
- **Q-8** Arus kas: owner-paid costs as a non-cash note, or as cash in and out? **Answered:** a
  **non-cash note**, not cash in and out (Prive receipts the same). (§4.2)
- **Q-9** Legacy purchases: date on the purchase date or the day the stock was entered?
  **Answered:** the **purchase date** (`purchased_at`). (§4.3)
- **Added from Q-12:** the business bank account (1-1201 "Bank Ammari", opened 9 Oct 2026) is held in
  the name of **Muhammad Tangguh Riyadi**, the owner's husband, while the taxpayer is Ajeng; it is used
  exclusively for the business. **Decided final by the owner:** acceptable (policy note for D-17,
  §10).

**For the owner** (final)

- **Q-10** Must "Dibayar dari" agree with the method? **Answered:** no. Any combination is allowed;
  unusual combinations show a warning only. Expenses paid from a marketplace balance keep "Saldo
  marketplace" and no "Dibayar dari" (plan's reading, unchanged). (§3.2, §7.1)
- **Q-11** Legacy purchases without an attachment: block the close, or warn? **Answered:** warn at
  month close only, **never block**. (§6.3, §7.3)
- **Q-12** When was the Bank Ammari account opened; rename 1-1201? **Answered:** rename 1-1201 to
  **"Bank Ammari"**. Opened **9 Oct 2026**, in the name of Muhammad Tangguh Riyadi. "Bank Ammari" is
  not selectable as a source before 2026-10-09; anything paid before that date is "Dana pribadi
  pemilik". (§1.3, §3.2, §7.1, D-17, D-26)
- **Q-13** Will you back-enter the missing October expenses and payments? **Answered:** yes, by hand;
  the list is §15. October closes only once the owner says it is complete.
- **Q-14** Timing, and Shopee? **Answered:** sessions start after the launch, **from 8 Dec 2026**.
  Shopee had no real Oct-Nov orders and import 7c is done (28 Nov 2026), so nothing waits on Shopee.
  (§1.3, §11, §13)
- **Q-15** Purchase-document notas (`purchase_attachments`): leave as they are? **Answered:** no,
  they **also use the new attachments with descriptions** (added to B7's scope; 0-10 per PO). (§3.4,
  §6.3, §7.2, S7, S9)

---

## 15. Data yang perlu diinput pemilik (checklist)

The owner enters these by hand (Q-13) after release B is live (runbook P5) and before closing
October, then November. Every money-out item asks for **"Dibayar dari"**: before 9 Oct 2026 always
"Dana pribadi pemilik"; from 9 Oct "Bank Ammari" only if it really left the Bank Ammari account.
Every attachment needs a description (3-200 characters). Prefer one record per real payment, dated
the day the money moved.

| # | What is missing | Period | Where in admin | What to attach |
|---|---|---|---|---|
| 1 | Business expenses (Biaya) not in the app: packaging, transport, printing, tools, fees, etc. | 1-26 Oct 2026 (nothing before 27 Oct was recorded) | Biaya → Catat biaya (`/expenses`) | nota / struk / bukti transfer / chat screenshot showing the amount |
| 2 | Ad and endorsement spend (Iklan) not in the app | 1-26 Oct 2026 | Iklan → Catat biaya (`/ads`) | invoice or top-up receipt from the ad platform, endorsement agreement or transfer proof |
| 3 | Supplier payments for POs (fabric, accessories) | before 24 Oct 2026 | Pembelian → the PO (`/purchases/[id]`) → Catat pembayaran | bukti transfer or signed cash receipt; the supplier nota on the PO's nota section (#9) |
| 4 | Tailor / production payments for batches | before 24 Oct 2026 | Produksi → the batch (`/production/[id]`) → Catat pembayaran | bukti transfer, signed receipt, or the tailor's invoice |
| 5 | Payment method of Oct-Nov manual orders (WhatsApp/Instagram/offline) without a payment record | 1 Oct-25 Nov 2026 (nothing before 26 Nov was recorded) | Pesanan → the order (`/orders/[id]`) → Isi cara bayar; choose "Rekening pribadi pemilik (prive)" if the money went to a personal account | bukti transfer from the customer, or nothing for cash (the record keeps no file today) |
| 6 | Cancelled manual test orders that still show `manual_payment_missing` | Oct-Nov 2026 | Akuntansi → Perlu dicek (filter October / November) → override with reason "Pesanan uji coba, tidak ada uang masuk" | none |
| 7 | TikTok payouts that went to a personal account | Oct-Nov 2026 | Integrasi → TikTok Shop → Keuangan (`/settings/integrations/tiktok/finance`) → "Dicairkan ke rekening pribadi pemilik"; first "Ambil riwayat" from 1 Oct (`/settings/integrations/tiktok/backfill`) | none in the app (TikTok's payout record is the source); keep the bank mutation screenshot outside the app |
| 8 | "Dibayar dari" and attachments for legacy purchases (pre-PO raw purchases) | before 19 Oct 2026 | Pembelian → Pembelian lama (`/purchases/legacy`) → the row → Dibayar dari, Tambah lampiran | supplier nota, struk or bukti transfer (missing ones only warn at close, Q-11) |
| 9 | PO notas not yet uploaded, and descriptions for existing ones | Oct-Nov 2026 | Pembelian → the PO (`/purchases/[id]`) → Nota | the supplier's nota/invoice |
| 10 | Biteship top-ups | Oct-Nov 2026 | Akuntansi → Jurnal umum → Jurnal baru (`/accounting/journal/new`) → template "Top-up Biteship", with "Dibayar dari" | Biteship top-up receipt and bukti transfer |
| 11 | Marketplace balance withdrawals to a personal account not covered by #7 | Oct-Nov 2026 | Akuntansi → Jurnal baru → template "Penarikan saldo marketplace ke rekening pribadi" | withdrawal screenshot from the seller center |
| 12 | Stock, tools and balances that existed before 1 Oct 2026 (in-kind contribution, Q-3) | as of 30 Sep 2026 | Akuntansi → Saldo awal (`/accounting/opening-balance`) → review the proposal, add tools/balances → Posting "Setoran modal barang 1 Oktober 2026" | stock count photo or list, old notas for tools, balance screenshots |
| 13 | Review backfilled "Dibayar dari" ("Default, belum diperiksa") and change the wrong ones (e.g. paid from Bank Ammari on/after 9 Oct) | Oct-Nov 2026 | `/expenses`, `/ads`, PO and batch payment lists, `/purchases/legacy`: filter "Dibayar dari" | none |
| 14 | "Dibayar dari" on December records made before the S3 release | from 1 Dec 2026 | same lists, filter "Belum dipilih" (or Perlu dicek, issue `paid_from_missing`) | as for #1-#4 |
| 15 | Confirm, outside the app, that Saldo Penjual Shopee/TikTok, Midtrans and Biteship were 0 (or did not exist) on 30 Sep 2026; Bank Ammari did not exist yet | 30 Sep 2026 | outside the app; a non-zero one goes into #12 | screenshots kept with #12 |

When every row is done for a month, the owner tells the accountant, and the month is reviewed and
closed (runbook P6-P8).
