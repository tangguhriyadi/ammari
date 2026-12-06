import "server-only";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import {
  accountMappings,
  accounts,
  businessExpenses,
  expenseCategories,
  expenseItems,
  fixedAssets,
  journalEntries,
  MIDTRANS_PAYOUT_SOURCE_TYPE,
  postingIssues,
  postingRuns,
  productionBatches,
  purchases,
  supplierPayments,
  type PostingRunTrigger,
} from "@ammari/db/schema";
import { crossesCutover } from "./books";
import { inReadCommitted, insertLines, insertReversal, loadClosedMonths, nextEntryNo, truncateDescription, type Database, type Tx } from "./ledger-write";
import { getBooksStart } from "./books-start";
import { isCalendarDate, jakartaDateOf, monthStartOf, postingDateFor } from "./dates";
import { fixedAssetRule, type FixedAssetSnapshot } from "./rules/fixed-assets";
import { PERIOD_CLOSE_SOURCE_TYPES } from "./period-close";
import { comparableActiveHash, decideAction, guardHold, planEvent, type GuardHold, type PlannedOutcome } from "./plan";
import { expenseRule, type ExpenseSnapshot } from "./rules/expenses";
import { supplierPaymentRule, type SupplierPaymentSnapshot } from "./rules/supplier-payments";
import { purchaseChainRule, type PurchaseDocumentSnapshot } from "./rules/purchases";
import { rawMaterialAdjustmentRule, type RawMaterialMovementSnapshot } from "./rules/raw-materials";
import { loadLegacyPurchaseSnapshots, loadPurchaseDocumentSnapshots, loadRawMaterialMovementSnapshots } from "./purchase-loaders";
import { legacyPurchaseRule, type LegacyPurchaseSnapshot } from "./rules/legacy-purchases";
import { productionChainRule, type ProductionBatchSnapshot } from "./rules/production";
import { defectDisposalRule, finishedGoodsAdjustmentRule, type DefectDisposalSnapshot, type FinishedGoodsAdjustmentSnapshot } from "./rules/inventory";
import { salesRule, type OrderSnapshot } from "./rules/sales";
import { loadOrderSnapshots } from "./sales-loaders";
import { marketplaceRefundRule, type MarketplaceRefundSnapshot } from "./rules/marketplace-refunds";
import { tiktokAdjustmentRule, tiktokPayoutRule, type TikTokAdjustmentSnapshot, type TikTokPayoutSnapshot } from "./rules/tiktok-finance";
import { loadMarketplaceRefundSnapshots, loadTikTokAdjustmentSnapshots, loadTikTokPayoutSnapshots } from "./tiktok-loaders";
import { loadDefectDisposalSnapshots, loadFinishedGoodsAdjustmentSnapshots, loadProductionBatchSnapshots } from "./production-loaders";
import { midtransPayoutKey, midtransPayoutRule, type MidtransPayoutSnapshot } from "./rules/midtrans-payout";
import { loadMidtransPayoutSnapshots, lockMidtransPayout } from "./midtrans-payout-loaders";
import { ENGINE_ENTRY_KINDS, type AccountInfo, type PostingContext, type PostingEvent, type PostingKey, type PostingRule } from "./rules/types";

// The posting runner (docs/plans/accounting.md §2, Session 2). Reads source records, asks each
// rule what the ledger should hold, and per posting key does one of: nothing (identical active
// journal) | insert | reverse + insert (source, mapping or rule version changed) | reverse (the
// source no longer produces a journal) | a posting issue. Running it twice changes nothing.
//
// Concurrency: each write happens in its own READ COMMITTED transaction (the 0049 period-lock
// trigger refuses any other level) under a per-key advisory lock, re-reading the active journal
// inside the lock; the partial unique index journal_entries_active_source_key is the backstop. So
// two concurrent runs never post the same key twice. Session 12: callers go through
// runPostingExclusive (one run at a time, stale "running" rows closed); see "Run-level lock".
//
// Never called from an existing write path (the ledger is derived, plan §2): only the "Posting
// sekarang" button and the cron route (apps/web /api/internal/accounting/posting).

export type { Database } from "./ledger-write";
export { getBooksStart } from "./books-start";
export { loadProductionBatchSnapshots } from "./production-loaders";
export { loadLegacyPurchaseSnapshots } from "./purchase-loaders";
export { loadOrderSnapshots } from "./sales-loaders";
export { loadMarketplaceRefundSnapshots, loadTikTokAdjustmentSnapshots, loadTikTokPayoutSnapshots } from "./tiktok-loaders";
export { hasActiveMidtransPayoutJournal, loadMidtransPayoutSnapshots, lockMidtransPayout } from "./midtrans-payout-loaders";

/** A rule plus the loader for its snapshots. */
export interface PostingSource {
  name: string;
  ruleVersion: number;
  events(db: Database, context: PostingContext): Promise<PostingEvent[]>;
  /** Optional, for a source whose writes share a lock with other paths (W12: the per-payout lock of ingest, the
   * admin actions and the 0071 trigger). Called first inside the key's write transaction, BEFORE the runner's own
   * per-key lock and any month lock, so the lock order is always "source lock → posting key → month": it takes
   * the source's lock and re-derives the event from the database as it is now. false = the source changed since
   * the pre-read; nothing is written for the key in this run (the next run re-plans it). */
  beforeWrite?(tx: Tx, planned: PlannedOutcome, context: PostingContext): Promise<boolean>;
}

function postingSource<S>(rule: PostingRule<S>, load: (db: Database) => Promise<S[]>): PostingSource {
  return {
    name: rule.name,
    ruleVersion: rule.ruleVersion,
    async events(db, context) {
      const snapshots = await load(db);
      return snapshots.flatMap((snapshot) => rule.events(snapshot, context));
    },
  };
}

export async function loadExpenseSnapshots(db: Database): Promise<ExpenseSnapshot[]> {
  return db
    .select({
      id: businessExpenses.id,
      expenseNo: businessExpenses.expenseNo,
      expenseDate: businessExpenses.expenseDate,
      categoryCode: businessExpenses.category,
      categoryName: sql<string>`${expenseCategories.name}::text`,
      itemId: businessExpenses.itemId,
      itemName: sql<string | null>`${expenseItems.name}::text`,
      amount: businessExpenses.amount,
      method: businessExpenses.method,
      paidFrom: businessExpenses.paidFrom,
      channelId: businessExpenses.channelId,
      voidedAt: businessExpenses.voidedAt,
    })
    .from(businessExpenses)
    .innerJoin(expenseCategories, eq(expenseCategories.code, businessExpenses.category))
    .leftJoin(expenseItems, eq(expenseItems.id, businessExpenses.itemId))
    .orderBy(asc(businessExpenses.expenseDate), asc(businessExpenses.createdAt));
}

export async function loadSupplierPaymentSnapshots(db: Database): Promise<SupplierPaymentSnapshot[]> {
  const rows = await db
    .select({
      id: supplierPayments.id,
      paymentNo: supplierPayments.paymentNo,
      targetType: supplierPayments.targetType,
      purchaseNo: purchases.purchaseNo,
      batchNo: productionBatches.batchNo,
      supplierId: supplierPayments.supplierId,
      supplierName: supplierPayments.supplierName,
      paidAt: supplierPayments.paidAt,
      amount: supplierPayments.amount,
      method: supplierPayments.method,
      voidedAt: supplierPayments.voidedAt,
    })
    .from(supplierPayments)
    .leftJoin(purchases, eq(purchases.id, supplierPayments.purchaseId))
    .leftJoin(productionBatches, eq(productionBatches.id, supplierPayments.productionBatchId))
    .orderBy(asc(supplierPayments.paidAt), asc(supplierPayments.createdAt));
  return rows.map(({ purchaseNo, batchNo, ...row }) => {
    const documentNo = purchaseNo ?? batchNo;
    // Both FKs are enforced and exactly one target is set (supplier_payments_exactly_one_target_check).
    if (!documentNo) throw new Error(`supplier payment ${row.paymentNo} has no target document`);
    return { ...row, documentNo };
  });
}

export function expenseSource(rule: PostingRule<ExpenseSnapshot> = expenseRule): PostingSource {
  return postingSource(rule, loadExpenseSnapshots);
}

export function supplierPaymentSource(rule: PostingRule<SupplierPaymentSnapshot> = supplierPaymentRule): PostingSource {
  return postingSource(rule, loadSupplierPaymentSnapshots);
}

/** P1, P2, P3/P4 (with the document chain), P5, P6 (Session 7). */
export function purchaseChainSource(rule: PostingRule<PurchaseDocumentSnapshot> = purchaseChainRule): PostingSource {
  return postingSource(rule, loadPurchaseDocumentSnapshots);
}

/** P7 (Session 7). */
export function rawMaterialAdjustmentSource(rule: PostingRule<RawMaterialMovementSnapshot> = rawMaterialAdjustmentRule): PostingSource {
  return postingSource(rule, loadRawMaterialMovementSnapshots);
}

/** Legacy (pre-PO) raw purchases, paid in full on their purchase date (books-from-october.md §4.3). */
export function legacyPurchaseSource(rule: PostingRule<LegacyPurchaseSnapshot> = legacyPurchaseRule): PostingSource {
  return postingSource(rule, loadLegacyPurchaseSnapshots);
}

/** R1-R5 with the batch payments on the position rule (Session 8). */
export function productionChainSource(rule: PostingRule<ProductionBatchSnapshot> = productionChainRule): PostingSource {
  return postingSource(rule, loadProductionBatchSnapshots);
}

/** A1 (Session 8). */
export function finishedGoodsAdjustmentSource(rule: PostingRule<FinishedGoodsAdjustmentSnapshot> = finishedGoodsAdjustmentRule): PostingSource {
  return postingSource(rule, loadFinishedGoodsAdjustmentSnapshots);
}

/** A2 (Session 8). */
export function defectDisposalSource(rule: PostingRule<DefectDisposalSnapshot> = defectDisposalRule): PostingSource {
  return postingSource(rule, loadDefectDisposalSnapshots);
}

/** S1-S6, W1, W3, W4, W9, W10, M1, M2 (Session 9). */
export function salesSource(rule: PostingRule<OrderSnapshot> = salesRule): PostingSource {
  return postingSource(rule, loadOrderSnapshots);
}

/** S7 refund-only (TikTok T8, marketplace_refunds). */
export function marketplaceRefundSource(rule: PostingRule<MarketplaceRefundSnapshot> = marketplaceRefundRule): PostingSource {
  return postingSource(rule, loadMarketplaceRefundSnapshots);
}

/** M3 TikTok payouts (TikTok T8). */
export function tiktokPayoutSource(rule: PostingRule<TikTokPayoutSnapshot> = tiktokPayoutRule): PostingSource {
  return postingSource(rule, loadTikTokPayoutSnapshots);
}

/** M5 TikTok statement adjustments (TikTok T8). */
export function tiktokAdjustmentSource(rule: PostingRule<TikTokAdjustmentSnapshot> = tiktokAdjustmentRule): PostingSource {
  return postingSource(rule, loadTikTokAdjustmentSnapshots);
}

/** Re-plans `planned`'s key from `events` and reports whether the outcome is still the same one. */
function samePlan(planned: PlannedOutcome, events: PostingEvent[], ruleVersion: number, context: PostingContext): boolean {
  const event = events.find((candidate) => keyString(candidate.key) === keyString(planned.key));
  const now: PlannedOutcome = event ? planEvent(event, ruleVersion, context) : { kind: "none", key: planned.key, sourceDate: planned.sourceDate };
  if (now.kind !== planned.kind) return false;
  if (now.kind === "journal" && planned.kind === "journal") return now.contentHash === planned.contentHash && now.sourceDate === planned.sourceDate;
  return true;
}

/** Open W12 issues whose payout no longer has a live email row or an active journal (the owner's "Tolak", also when
 * it committed while a run was recording the issue): a `none` event, so the run resolves them. A key with an active
 * journal is never included, so this can never reverse one. */
async function orphanedMidtransPayoutEvents(db: Database): Promise<PostingEvent[]> {
  const rows = (await db.execute(sql`
    select distinct i.source_id, i.source_event, i.source_date::text as source_date
    from posting_issues i
    where i.source_type = ${MIDTRANS_PAYOUT_SOURCE_TYPE} and i.resolved_at is null and i.source_date is not null
      and not exists (select 1 from midtrans_payout_emails e where e.payout_id = i.source_id and e.status not in ('rejected', 'duplicate'))
      and not exists (select 1 from journal_entries j where j.source_type = i.source_type and j.source_id = i.source_id
                        and j.source_event = i.source_event and j.kind = 'system' and j.reversed_by_entry_id is null)
  `)) as unknown as { source_id: string; source_event: string; source_date: string }[];
  return rows.map((row) => ({
    key: { sourceType: MIDTRANS_PAYOUT_SOURCE_TYPE, sourceId: row.source_id, sourceEvent: row.source_event },
    sourceDate: row.source_date,
    outcome: { kind: "none" as const },
  }));
}

/** W12 Midtrans payouts from the "Payout Request" email (midtrans-payout-email.md §6). Each write takes the
 * per-payout advisory lock first (§7 "Concurrency", the same lock as the 0071 journal guard and the admin
 * actions) and re-reads the row, so an approve / void / mark-manual that committed after the pre-read is seen
 * before anything is inserted or reversed. */
export function midtransPayoutSource(rule: PostingRule<MidtransPayoutSnapshot> = midtransPayoutRule): PostingSource {
  return {
    name: rule.name,
    ruleVersion: rule.ruleVersion,
    async events(db, context) {
      const events = (await loadMidtransPayoutSnapshots(db)).flatMap((snapshot) => rule.events(snapshot, context));
      return [...events, ...(await orphanedMidtransPayoutEvents(db))];
    },
    async beforeWrite(tx, planned, context) {
      await lockMidtransPayout(tx, planned.key.sourceId);
      const snapshots = await loadMidtransPayoutSnapshots(tx, { payoutId: planned.key.sourceId });
      return samePlan(planned, snapshots.flatMap((snapshot) => rule.events(snapshot, context)), rule.ruleVersion, context);
    },
  };
}

export interface MidtransPayoutNowResult {
  /** What W12 says for the payout now. */
  outcome: "journal" | "none" | "issue";
  inserted: number;
  reversed: number;
  /** The runner's guard left the active journal alone (books-from-october.md §4.1): nothing was written. */
  held: GuardHold | null;
  issueCode: string | null;
}

/** W12 for ONE payout, right now, inside the caller's transaction (midtrans-payout-email.md §6.5): the same plan and
 * write a posting run makes for the key, in the same lock order. The caller must already hold lockMidtransPayout
 * (the source lock), so the order is "payout → posting key → month", as in a run's beforeWrite. Used by "Batalkan
 * pembukuan", so the reversal commits together with the void or not at all. An issue is only reported: the next run
 * records it (an issue never writes a journal). */
export async function postMidtransPayoutNow(tx: Tx, payoutId: string, rule: PostingRule<MidtransPayoutSnapshot> = midtransPayoutRule): Promise<MidtransPayoutNowResult> {
  const context = await loadPostingContext(tx);
  const keyText = keyString(midtransPayoutKey(payoutId));
  const snapshots = await loadMidtransPayoutSnapshots(tx, { payoutId });
  const event = snapshots.flatMap((snapshot) => rule.events(snapshot, context)).find((candidate) => keyString(candidate.key) === keyText);
  if (!event) return { outcome: "none", inserted: 0, reversed: 0, held: null, issueCode: null };
  const planned = planEvent(event, rule.ruleVersion, context);
  if (planned.kind === "issue") return { outcome: "issue", inserted: 0, reversed: 0, held: null, issueCode: planned.issueCode };
  const written = await writePlanned(tx, planned, event, { ruleVersion: rule.ruleVersion, booksStart: context.postingStartDate });
  if (!written.held) await resolveIssues(tx, planned.key, null);
  return { outcome: planned.kind, inserted: written.inserted, reversed: written.reversed, held: written.held, issueCode: null };
}

/** The fixed asset register (Session 11, D-19). `now` fixes the current Jakarta month, the last
 * month whose depreciation is posted. */
export async function loadFixedAssetSnapshots(db: Database, now: Date = new Date()): Promise<FixedAssetSnapshot[]> {
  const asOfMonth = monthStartOf(jakartaDateOf(now));
  const rows = await db
    .select({
      id: fixedAssets.id,
      name: fixedAssets.name,
      usefulLifeMonths: fixedAssets.usefulLifeMonths,
      acquisitionDate: fixedAssets.acquisitionDate,
      cost: fixedAssets.cost,
      assetAccountCode: fixedAssets.assetAccountCode,
      accumulatedAccountCode: fixedAssets.accumulatedAccountCode,
      fundingAccountCode: fixedAssets.fundingAccountCode,
      disposedOn: fixedAssets.disposedOn,
      disposalProceeds: fixedAssets.disposalProceeds,
      disposalCashAccountCode: fixedAssets.disposalCashAccountCode,
      voidedAt: fixedAssets.voidedAt,
    })
    .from(fixedAssets)
    .orderBy(asc(fixedAssets.acquisitionDate), asc(fixedAssets.createdAt), asc(fixedAssets.id));
  return rows.map(({ voidedAt, ...row }) => ({ ...row, voided: voidedAt !== null, asOfMonth }));
}

/** Acquisition, monthly depreciation and disposal of the fixed asset register (Session 11). */
export function fixedAssetSource(options: { now?: Date; rule?: PostingRule<FixedAssetSnapshot> } = {}): PostingSource {
  return postingSource(options.rule ?? fixedAssetRule, (db) => loadFixedAssetSnapshots(db, options.now));
}

/** Every rule posting so far: E1-E2 (expenses), the purchase chain P1-P6, P7, the production chain
 * R1-R5 (batch payments included, Session 8), legacy purchases (books-from-october.md S4), A1 and A2, and the sales chain (Session 9: S1-S6,
 * W1, W3, W4, W9, W10, M1, M2) and the fixed asset register (Session 11: acquisition, depreciation,
 * disposal), and TikTok T8: S7 refund-only (after the sales chain, so the M1 it waits for is posted
 * first in the same run), M3 payouts and M5 statement adjustments, and W12 Midtrans payouts from the payout
 * email (midtrans-payout-email.md, D-28). W2 (rules/midtrans.ts) stays out until fee work A exists: today no
 * order_channel_fees row has the `payment_gateway_fee` component (the `source` column exists since 0061,
 * written by TikTok T7 for marketplace fees; M2 does not read it). W5 is retired (D-28): W12 is the only rule
 * that books Midtrans money into the bank, and order_settlements only ever feeds Rekonsiliasi check 3a. Each posting key is emitted by exactly one
 * source. The production chain runs after the purchase chain, so a batch's consumption (R1) is
 * booked after the receipts that brought the material in, within the same run. The supplier_payment
 * rule (Session 2) emits nothing any more and is not listed. */
export function defaultPostingSources(now?: Date): PostingSource[] {
  return [
    expenseSource(),
    purchaseChainSource(),
    legacyPurchaseSource(),
    rawMaterialAdjustmentSource(),
    productionChainSource(),
    finishedGoodsAdjustmentSource(),
    defectDisposalSource(),
    salesSource(),
    // W12 after the sales chain: c6 compares gross with the open 1-1301, which W1/W4 of this run already moved.
    midtransPayoutSource(),
    marketplaceRefundSource(),
    tiktokPayoutSource(),
    tiktokAdjustmentSource(),
    fixedAssetSource(now ? { now } : {}),
  ];
}

/** Everything a rule may read besides its snapshot. The posting start is the books start from the
 * database (getBooksStart, migration 0066) unless the caller passes one (tests, scripts). */
export async function loadPostingContext(db: Database, postingStartDate?: string): Promise<PostingContext> {
  if (postingStartDate !== undefined && !isCalendarDate(postingStartDate)) throw new Error(`postingStartDate is not a calendar date: ${JSON.stringify(postingStartDate)}`);
  const [mappingRows, accountRows, booksStart] = await Promise.all([
    db.select({ key: accountMappings.mappingKey, code: accountMappings.accountCode }).from(accountMappings),
    db
      .select({ code: accounts.code, type: accounts.type, isActive: accounts.isActive, isHeader: accounts.isHeader, systemKey: accounts.systemKey })
      .from(accounts),
    postingStartDate === undefined ? getBooksStart(db) : Promise.resolve(postingStartDate),
  ]);
  const accountMap = new Map<string, AccountInfo>();
  const systemAccounts = new Map<string, string>();
  for (const row of accountRows) {
    accountMap.set(row.code, { type: row.type, isActive: row.isActive, isHeader: row.isHeader });
    if (row.systemKey) systemAccounts.set(row.systemKey, row.code);
  }
  return {
    mappings: new Map(mappingRows.map((row) => [row.key, row.code])),
    systemAccounts,
    accounts: accountMap,
    postingStartDate: booksStart,
  };
}

export interface PostingRunOptions {
  trigger: PostingRunTrigger;
  triggeredByStaffUserId?: string | null;
  sources?: PostingSource[];
  /** Overrides the books start read from accounting_books (tests, scripts only). */
  postingStartDate?: string;
}

export interface PostingRunResult {
  runId: string;
  insertedCount: number;
  reversedCount: number;
  unchangedCount: number;
  issueCount: number;
  /** Keys whose write failed (recorded as `posting_failed` issues, included in issueCount). */
  failedCount: number;
  /** Keys left alone because their active journal has a higher rule_version (guardHold `newer_rule`). */
  newerRuleCount: number;
  /** Keys left alone because a `none` would have reversed a journal dated before the books start
   * (guardHold `before_books`). */
  beforeBooksCount: number;
}

/** Unambiguous even if a source id or event ever contains a separator character. */
function keyString(key: PostingKey): string {
  return JSON.stringify([key.sourceType, key.sourceId, key.sourceEvent]);
}

function keyCondition(key: PostingKey) {
  return and(eq(journalEntries.sourceType, key.sourceType), eq(journalEntries.sourceId, key.sourceId), eq(journalEntries.sourceEvent, key.sourceEvent));
}

interface ActiveEntry {
  id: string;
  entryNo: string;
  entryDate: string;
  sourceDate: string | null;
  ruleVersion: number | null;
  description: string;
  contentHash: string | null;
}

async function loadActiveEntries(db: Database): Promise<Map<string, ActiveEntry>> {
  const rows = await db
    .select({
      id: journalEntries.id,
      entryNo: journalEntries.entryNo,
      entryDate: journalEntries.entryDate,
      sourceDate: journalEntries.sourceDate,
      ruleVersion: journalEntries.ruleVersion,
      description: journalEntries.description,
      contentHash: journalEntries.contentHash,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      sourceEvent: journalEntries.sourceEvent,
    })
    .from(journalEntries)
    .where(and(inArray(journalEntries.kind, [...ENGINE_ENTRY_KINDS]), isNull(journalEntries.reversedByEntryId)));
  const map = new Map<string, ActiveEntry>();
  for (const { sourceType, sourceId, sourceEvent, ...entry } of rows) {
    if (sourceType && sourceId && sourceEvent) map.set(keyString({ sourceType, sourceId, sourceEvent }), entry);
  }
  return map;
}

async function loadActiveEntry(tx: Database, key: PostingKey): Promise<ActiveEntry | undefined> {
  const [row] = await tx
    .select({
      id: journalEntries.id,
      entryNo: journalEntries.entryNo,
      entryDate: journalEntries.entryDate,
      sourceDate: journalEntries.sourceDate,
      ruleVersion: journalEntries.ruleVersion,
      description: journalEntries.description,
      contentHash: journalEntries.contentHash,
    })
    .from(journalEntries)
    // Same filter as loadActiveEntries: only the engine's own journals are ever re-derived.
    .where(and(keyCondition(key), inArray(journalEntries.kind, [...ENGINE_ENTRY_KINDS]), isNull(journalEntries.reversedByEntryId)));
  return row;
}

/** A void (an event that only negates its original) is posted only while the original has an
 * active journal (plan §2) AND both are in the books (books.ts): an original journaled before the books
 * start (possible only if the start was ever moved later) is never negated from inside them. */
async function originalAllowsVoid(db: Database, original: PostingKey, voidDate: string, booksStart: string, acrossBooks = false): Promise<boolean> {
  const active = await loadActiveEntry(db, original);
  if (!active) return false;
  // A real event held behind a blocked original (requiresActiveJournalAcrossBooks) is not a negation:
  // once the original posts it follows, whichever set of books the original is in.
  return acrossBooks || !crossesCutover(active.sourceDate ?? active.entryDate, voidDate, booksStart);
}

type Dependency = Pick<PostingEvent, "requiresActiveJournalFor" | "requiresActiveJournalAcrossBooks">;

async function dependencyAllows(db: Database, event: Dependency, sourceDate: string, booksStart: string): Promise<boolean> {
  if (!event.requiresActiveJournalFor) return true;
  return originalAllowsVoid(db, event.requiresActiveJournalFor, sourceDate, booksStart, event.requiresActiveJournalAcrossBooks === true);
}

/** Reverses `active` with a mirrored reversal entry, dated on the original's date or, when that
 * month is closed, the first day of the first open month after it (D-23). */
async function reverseEntry(tx: Tx, key: PostingKey, active: ActiveEntry): Promise<void> {
  await insertReversal(tx, { ...active, ...key }, `Pembalik ${active.entryNo}: ${active.description}`, null);
}

async function insertEntry(tx: Tx, planned: Extract<PlannedOutcome, { kind: "journal" }>, closedMonths: ReadonlySet<string>): Promise<void> {
  const entryDate = postingDateFor(planned.sourceDate, closedMonths);
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      entryNo: await nextEntryNo(tx, entryDate),
      entryDate,
      sourceDate: planned.sourceDate,
      sourceType: planned.key.sourceType,
      sourceId: planned.key.sourceId,
      sourceEvent: planned.key.sourceEvent,
      ruleVersion: planned.ruleVersion,
      kind: planned.entryKind ?? "system",
      description: truncateDescription(planned.description),
      contentHash: planned.contentHash,
    })
    .returning({ id: journalEntries.id });
  if (!entry) throw new Error(`failed to insert the journal for ${keyString(planned.key)}`);
  await insertLines(tx, entry.id, planned.lines);
}

type WriteResult = { inserted: number; reversed: number; unchanged: number; held: GuardHold | null; stale?: boolean };

/** The write half for one key, under its advisory lock, re-deciding against the active journal as
 * it is now (another run may have posted it since the pre-read). */
async function applyPlanned(
  db: Database,
  planned: PlannedOutcome,
  dependency: Dependency,
  guard: { ruleVersion: number; booksStart: string },
  source: Pick<PostingSource, "beforeWrite">,
  context: PostingContext,
): Promise<WriteResult> {
  return inReadCommitted(db, async (tx) => {
    if (source.beforeWrite && !(await source.beforeWrite(tx, planned, context))) return { inserted: 0, reversed: 0, unchanged: 0, held: null, stale: true };
    return writePlanned(tx, planned, dependency, guard);
  });
}

/** The write half proper, inside the caller's transaction: the per-key posting lock, then the month locks. A
 * source lock (beforeWrite, or the caller's own) must already be held, so the order stays "source → key → month". */
async function writePlanned(tx: Tx, planned: PlannedOutcome, dependency: Dependency, guard: { ruleVersion: number; booksStart: string }): Promise<WriteResult> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ammari.posting'), hashtext(${keyString(planned.key)}))`);
  // Re-checked inside the transaction: the original's own reverse + repost is atomic, so a
  // committed original always has exactly one active journal.
  if (!(await dependencyAllows(tx, dependency, planned.sourceDate, guard.booksStart))) return { inserted: 0, reversed: 0, unchanged: 0, held: null };
  const active = await loadActiveEntry(tx, planned.key);
  // Re-checked against the journal as it is now (another run may have written it since the pre-read).
  const held = guardHold(planned, active, guard.ruleVersion, guard.booksStart);
  if (held) return { inserted: 0, reversed: 0, unchanged: 0, held };
  const action = decideAction(planned, comparableActiveHash(planned, active));
  if (action === "unchanged" || action === "skip" || action === "issue") return { inserted: 0, reversed: 0, unchanged: action === "unchanged" ? 1 : 0, held: null };
  const closedMonths = await loadClosedMonths(tx);
  let reversed = 0;
  if ((action === "reverse" || action === "reverse_and_insert") && active) {
    await reverseEntry(tx, planned.key, active);
    reversed = 1;
  }
  let inserted = 0;
  if ((action === "insert" || action === "reverse_and_insert") && planned.kind === "journal") {
    await insertEntry(tx, planned, closedMonths);
    inserted = 1;
  }
  return { inserted, reversed, unchanged: 0, held: null };
}

function countHold(result: PostingRunResult, held: GuardHold): void {
  if (held === "newer_rule") result.newerRuleCount += 1;
  else result.beforeBooksCount += 1;
}

interface OpenIssue {
  issueCode: string;
}

async function loadOpenIssues(db: Database): Promise<Map<string, OpenIssue[]>> {
  const rows = await db
    .select({ sourceType: postingIssues.sourceType, sourceId: postingIssues.sourceId, sourceEvent: postingIssues.sourceEvent, issueCode: postingIssues.issueCode })
    .from(postingIssues)
    .where(isNull(postingIssues.resolvedAt));
  const map = new Map<string, OpenIssue[]>();
  for (const row of rows) {
    const keyText = keyString(row);
    map.set(keyText, [...(map.get(keyText) ?? []), { issueCode: row.issueCode }]);
  }
  return map;
}

async function recordIssue(db: Database, runId: string, key: PostingKey, sourceDate: string | null, issueCode: string, details: Record<string, unknown>): Promise<void> {
  await db
    .insert(postingIssues)
    .values({ ...key, sourceDate, issueCode, details, lastRunId: runId })
    .onConflictDoUpdate({
      target: [postingIssues.sourceType, postingIssues.sourceId, postingIssues.sourceEvent, postingIssues.issueCode],
      targetWhere: isNull(postingIssues.resolvedAt),
      // greatest(): a concurrent run's insert of the same issue may carry a later first_seen_at
      // than this statement's now() (posting_issues_seen_check).
      set: { details, sourceDate, lastSeenAt: sql`greatest(now(), ${postingIssues.firstSeenAt})`, lastRunId: runId },
    });
}

/** Closes this key's open issues, except `keepCode` (the one this run raised again). */
async function resolveIssues(db: Database, key: PostingKey, keepCode: string | null): Promise<void> {
  await db
    .update(postingIssues)
    .set({ resolvedAt: sql`greatest(now(), ${postingIssues.firstSeenAt})` })
    .where(
      and(
        eq(postingIssues.sourceType, key.sourceType),
        eq(postingIssues.sourceId, key.sourceId),
        eq(postingIssues.sourceEvent, key.sourceEvent),
        isNull(postingIssues.resolvedAt),
        keepCode === null ? undefined : ne(postingIssues.issueCode, keepCode),
      ),
    );
}

/** The database's own message (drizzle wraps it as `cause` under a "Failed query: ..." text that
 * holds only the SQL and parameters). */
function errorMessage(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined;
  const message = cause?.message ?? (error instanceof Error ? error.message : String(error));
  return message.slice(0, 500);
}

/** One posting run over every source (plan §2). Records itself in posting_runs. A key that fails
 * to write becomes a `posting_failed` issue and the run goes on; a failure outside any key (e.g.
 * loading a source) marks the run failed and is re-thrown. */
export async function runPosting(db: Database, options: PostingRunOptions): Promise<PostingRunResult> {
  const sources = options.sources ?? defaultPostingSources();
  const [run] = await db
    .insert(postingRuns)
    .values({ trigger: options.trigger, triggeredByStaffUserId: options.triggeredByStaffUserId ?? null })
    .returning({ id: postingRuns.id });
  if (!run) throw new Error("failed to start a posting run");
  const result: PostingRunResult = {
    runId: run.id,
    insertedCount: 0,
    reversedCount: 0,
    unchangedCount: 0,
    issueCount: 0,
    failedCount: 0,
    newerRuleCount: 0,
    beforeBooksCount: 0,
  };

  try {
    const context = await loadPostingContext(db, options.postingStartDate);
    const [activeEntries, openIssues] = await Promise.all([loadActiveEntries(db), loadOpenIssues(db)]);

    for (const source of sources) {
      const events = await source.events(db, context);
      for (const event of events) {
        const keyText = keyString(event.key);
        const keyIssues = openIssues.get(keyText) ?? [];

        // A void whose original has no active journal (dated before the books start, or still held by
        // an issue) does nothing: no journal, no issue (plan §2). Checked against the database, not
        // the pre-read, because the original may have been posted earlier in this same run.
        if (event.requiresActiveJournalFor && !(await dependencyAllows(db, event, event.sourceDate, context.postingStartDate))) {
          if (keyIssues.length > 0) await resolveIssues(db, event.key, null);
          continue;
        }

        const planned = planEvent(event, source.ruleVersion, context);
        // Pre-read: most keys are unchanged, and those need no transaction or lock at all.
        const active = activeEntries.get(keyText);

        // The release A guards (books-from-october.md §4.1): a key whose active journal this rule
        // must not touch is left alone entirely: no write, no issue raised or resolved over it.
        const held = guardHold(planned, active, source.ruleVersion, context.postingStartDate);
        if (held) {
          countHold(result, held);
          continue;
        }

        if (planned.kind === "issue") {
          result.issueCount += 1;
          await recordIssue(db, run.id, planned.key, planned.sourceDate, planned.issueCode, planned.details);
          if (keyIssues.some((issue) => issue.issueCode !== planned.issueCode)) await resolveIssues(db, planned.key, planned.issueCode);
          continue;
        }

        const preAction = decideAction(planned, comparableActiveHash(planned, active));
        try {
          if (preAction === "unchanged") {
            result.unchangedCount += 1;
          } else if (preAction !== "skip") {
            const written = await applyPlanned(db, planned, event, { ruleVersion: source.ruleVersion, booksStart: context.postingStartDate }, source, context);
            if (written.held) {
              countHold(result, written.held);
              continue;
            }
            // The source changed between the pre-read and the lock: leave the key (and its issues) to the next run.
            if (written.stale) continue;
            result.insertedCount += written.inserted;
            result.reversedCount += written.reversed;
            result.unchangedCount += written.unchanged;
          }
        } catch (error) {
          result.failedCount += 1;
          result.issueCount += 1;
          console.error(`[accounting] posting ${keyText} failed`, error);
          await recordIssue(db, run.id, planned.key, planned.sourceDate, "posting_failed", { message: errorMessage(error) });
          continue;
        }
        if (keyIssues.length > 0) await resolveIssues(db, planned.key, null);
      }
    }
  } catch (error) {
    await db
      .update(postingRuns)
      .set({ status: "failed", finishedAt: sql`greatest(clock_timestamp(), ${postingRuns.startedAt})`, error: errorMessage(error) || "unknown error", ...counts(result) })
      .where(and(eq(postingRuns.id, run.id), runStillOurs()));
    throw error;
  }

  // Never expected outside a rollback (newer_rule) or a books start moved later (before_books): say so
  // loudly, besides the posting_runs counters.
  if (result.newerRuleCount > 0 || result.beforeBooksCount > 0) {
    console.warn("[accounting] posting run left keys alone (books-from-october.md §4.1)", {
      runId: run.id,
      newerRule: result.newerRuleCount,
      beforeBooks: result.beforeBooksCount,
    });
  }

  await db
    .update(postingRuns)
    .set({ status: "succeeded", finishedAt: sql`greatest(clock_timestamp(), ${postingRuns.startedAt})`, error: null, ...counts(result) })
    .where(and(eq(postingRuns.id, run.id), runStillOurs()));
  return result;
}

// ---------- Run-level lock (Session 12) ----------
//
// The cron route (apps/web /api/internal/accounting/posting) and "Posting sekarang" both go through
// runPostingExclusive: ONE posting run at a time. The per-key advisory locks above already keep two
// runs from posting the same key twice; this lock keeps a second run from scanning everything again
// while the first is still writing (wasted work, and two runs racing to record the same issues), and
// it makes "a run marked running is stale" decidable: whoever holds the lock knows no other run is
// alive. The lock is transaction-scoped, held by an idle transaction of its own on its own
// connection for as long as the run lasts, the same idiom as commerce's withExclusiveRun; if the
// process dies, Postgres drops it with the connection. Never waits: a second caller is told the run
// is busy.

/** The run lock's two keys (the two-int advisory lock space; the per-key locks use
 * hashtext('ammari.posting') as their first key, so they never collide). */
export const POSTING_RUN_LOCK_SQL = sql`hashtext('ammari.posting_run'), 0`;

/** A run still marked `running` this long after it started, found while holding the run lock,
 * belongs to a process that died (or to a release from before this lock, mid-deploy): no live run
 * can hold the lock alongside us. The margin only covers that deploy overlap. */
export const STALE_POSTING_RUN_MINUTES = 10;

export const STALE_POSTING_RUN_ERROR = "interrupted: the process stopped before the run finished";

export type ExclusivePostingRun = { ran: true; result: PostingRunResult; staleRunsClosed: number } | { ran: false };

/** Marks runs left `running` by a dead process as failed. Only call while holding the run lock. */
export async function closeStalePostingRuns(db: Database): Promise<number> {
  const rows = await db
    .update(postingRuns)
    .set({ status: "failed", finishedAt: sql`greatest(clock_timestamp(), ${postingRuns.startedAt})`, error: STALE_POSTING_RUN_ERROR })
    .where(and(eq(postingRuns.status, "running"), sql`${postingRuns.startedAt} < clock_timestamp() - make_interval(mins => ${STALE_POSTING_RUN_MINUTES})`))
    .returning({ id: postingRuns.id });
  if (rows.length > 0) console.warn("[accounting] closed posting runs left running by a stopped process", { count: rows.length });
  return rows.length;
}

/** runPosting under the run-level lock, after closing stale runs. `{ ran: false }` at once when
 * another run holds the lock. A failure of the lock transaction itself after the run finished (its
 * connection dropped) is logged and the finished run's result still returned: the journals are
 * committed on their own connections. */
export async function runPostingExclusive(db: Database, options: PostingRunOptions): Promise<ExclusivePostingRun> {
  let finished: { result: PostingRunResult; staleRunsClosed: number } | null = null;
  try {
    return await db.transaction(async (lockTx) => {
      await lockTx.execute(sql`set local idle_in_transaction_session_timeout = 0`);
      const [row] = await lockTx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${POSTING_RUN_LOCK_SQL}) as locked`);
      if (!row?.locked) return { ran: false } as const;
      // In a test the caller's db is already a transaction (the same connection as lockTx); the
      // run then works inside the lock transaction, which is what such a caller wants anyway.
      const workDb: Database = db instanceof PgTransaction ? lockTx : db;
      const staleRunsClosed = await closeStalePostingRuns(workDb);
      const result = await runPosting(workDb, options);
      finished = { result, staleRunsClosed };
      return { ran: true, result, staleRunsClosed } as const;
    });
  } catch (error) {
    if (finished === null) throw error;
    console.warn("[accounting] posting run lock transaction failed after the run finished; its result stands", { message: errorMessage(error) });
    const done = finished as { result: PostingRunResult; staleRunsClosed: number };
    return { ran: true, result: done.result, staleRunsClosed: done.staleRunsClosed };
  }
}

/** The run's own row may have been closed as stale meanwhile (its lock connection dropped mid-run
 * and a later run took the lock after STALE_POSTING_RUN_MINUTES): the finished run still records
 * its real outcome over that "interrupted" mark, and never fails on it. */
function runStillOurs() {
  return or(eq(postingRuns.status, "running"), and(eq(postingRuns.status, "failed"), eq(postingRuns.error, STALE_POSTING_RUN_ERROR)));
}

function counts(result: PostingRunResult) {
  return {
    insertedCount: result.insertedCount,
    reversedCount: result.reversedCount,
    unchangedCount: result.unchangedCount,
    issueCount: result.issueCount,
    newerRuleCount: result.newerRuleCount,
    beforeBooksCount: result.beforeBooksCount,
  };
}

// ---------- Rekonsiliasi check 5: posting completeness (plan §6.3, Session 10) ----------

/** Why a source event is not (correctly) in the ledger although no open issue explains it. */
export type PostingGapStatus =
  /** The rule says "post this journal" and there is no active journal for the key. */
  | "missing"
  /** An active journal exists but differs from what the rule says now (source, mapping or rule changed). */
  | "outdated"
  /** The rule posts nothing any more but a journal is still active. */
  | "stale"
  /** The rule raises an issue that is not in the open-issue queue yet. */
  | "issue_unrecorded";

export interface PostingGap {
  key: PostingKey;
  sourceDate: string;
  status: PostingGapStatus;
  issueCode?: string;
}

export interface PostingCompleteness {
  /** Source events dated in the window the rules produce a journal or an issue for. */
  checkedEvents: number;
  /** ... of which the identical journal is active. */
  posted: number;
  /** ... of which an open posting issue explains the missing journal. */
  withOpenIssue: number;
  /** Events held behind their original (a void, a held return), which posts nothing yet. */
  held: number;
  /** Events whose active journal the runner's guards leave alone (guardHold): written by a higher
   * rule_version (`newer_rule`), or dated before the books start where the rule now says `none`
   * (`before_books`). Never gaps: a posting run does not change them either. */
  newerRule: number;
  beforeBooks: number;
  gaps: PostingGap[];
  /** Active system journals in the window whose key no rule produces any more (e.g. a source
   * that vanished): the next run does not touch them, so they need a look. Only meaningful with the
   * full default source list (a subset reports every other source's journals here). */
  orphans: { key: PostingKey; entryNo: string; entryDate: string }[];
}

/**
 * Read-only dry run of the posting runner over every source (plan §6.3 check 5: "every source event
 * from the books start has an active journal or an open issue"). Writes nothing: it compares what each
 * rule would post for events dated in [from, to] with the active journals and the open issues as
 * they are now. A gap means "Posting sekarang" has not run since the source changed (or a write
 * failed without an issue); after a successful run every gap is gone.
 */
export async function checkPostingCompleteness(
  db: Database,
  window: { from: string; to: string },
  options: { sources?: PostingSource[]; postingStartDate?: string } = {},
): Promise<PostingCompleteness> {
  const sources = options.sources ?? defaultPostingSources();
  const context = await loadPostingContext(db, options.postingStartDate);
  const [activeEntries, openIssues] = await Promise.all([loadActiveEntries(db), loadOpenIssues(db)]);
  const result: PostingCompleteness = { checkedEvents: 0, posted: 0, withOpenIssue: 0, held: 0, newerRule: 0, beforeBooks: 0, gaps: [], orphans: [] };
  const emitted = new Set<string>();
  const inWindow = (date: string) => date >= window.from && date <= window.to;

  for (const source of sources) {
    for (const event of await source.events(db, context)) {
      const keyText = keyString(event.key);
      emitted.add(keyText);
      if (!inWindow(event.sourceDate)) continue;
      if (event.requiresActiveJournalFor) {
        // Same rule as dependencyAllows, against the pre-read (nothing is written here).
        const original = activeEntries.get(keyString(event.requiresActiveJournalFor));
        const allowed = !!original && (event.requiresActiveJournalAcrossBooks === true || !crossesCutover(original.sourceDate ?? original.entryDate, event.sourceDate, context.postingStartDate));
        if (!allowed) {
          if (event.outcome.kind !== "none") result.held += 1;
          continue;
        }
      }
      const planned = planEvent(event, source.ruleVersion, context);
      const active = activeEntries.get(keyText);
      // Same guards as runPosting: what the runner leaves alone is not a gap.
      const guarded = guardHold(planned, active, source.ruleVersion, context.postingStartDate);
      if (guarded === "newer_rule") {
        result.newerRule += 1;
        continue;
      }
      if (guarded === "before_books") {
        result.beforeBooks += 1;
        continue;
      }
      const issues = openIssues.get(keyText) ?? [];
      if (planned.kind === "none") {
        if (active) result.gaps.push({ key: planned.key, sourceDate: planned.sourceDate, status: "stale" });
        continue;
      }
      result.checkedEvents += 1;
      if (planned.kind === "issue") {
        if (issues.some((issue) => issue.issueCode === planned.issueCode)) result.withOpenIssue += 1;
        else result.gaps.push({ key: planned.key, sourceDate: planned.sourceDate, status: "issue_unrecorded", issueCode: planned.issueCode });
        continue;
      }
      const action = decideAction(planned, comparableActiveHash(planned, active));
      if (action === "unchanged") result.posted += 1;
      // A failed write leaves a posting_failed issue: explained, not a silent gap. Any other open
      // issue on the key is stale (e.g. a mapping fixed since): the next run resolves it, so it is a gap.
      else if (issues.some((issue) => issue.issueCode === "posting_failed")) result.withOpenIssue += 1;
      else result.gaps.push({ key: planned.key, sourceDate: planned.sourceDate, status: action === "insert" ? "missing" : "outdated" });
    }
  }

  for (const [keyText, entry] of activeEntries) {
    if (emitted.has(keyText)) continue;
    const date = entry.sourceDate ?? entry.entryDate;
    if (!inWindow(date)) continue;
    const [sourceType, sourceId, sourceEvent] = JSON.parse(keyText) as [string, string, string];
    // The PPh final accrual is written by the month close (period-close.ts), not by a rule.
    if (PERIOD_CLOSE_SOURCE_TYPES.includes(sourceType)) continue;
    result.orphans.push({ key: { sourceType, sourceId, sourceEvent }, entryNo: entry.entryNo, entryDate: entry.entryDate });
  }
  result.gaps.sort((a, b) => a.sourceDate.localeCompare(b.sourceDate) || keyString(a.key).localeCompare(keyString(b.key)));
  result.orphans.sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.entryNo.localeCompare(b.entryNo));
  return result;
}
