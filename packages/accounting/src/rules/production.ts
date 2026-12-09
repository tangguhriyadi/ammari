import type { CostComponentType, PaidFromSource, ProductionBatchClosingKind, ProductionBatchStatus, ProductionCostingMethod, ProductionReceiptStatus, SupplierPaymentMethod } from "@ammari/db/schema";
import { jakartaDateOf } from "../dates";
import type { JournalLineDraft } from "../journal";
import {
  mappedAccount,
  resolveOrIssue,
  systemAccount,
  type PostingContext,
  type PostingEvent,
  type PostingKey,
  type PostingOutcome,
  type PostingRule,
} from "./types";
import { DEFECT_MOVEMENT_SOURCE_TYPE, GOODS_RECEIPT_ITEM_SOURCE_TYPE } from "./purchases";
import { SUPPLIER_PAYMENT_SOURCE_TYPE } from "./supplier-payments";
import { PAID_FROM_MISSING_ISSUE, paidFromSide } from "./funding";

// Production (docs/plans/accounting.md §4.5, Session 8). One production batch is one document; its
// events are posted from the records the app already writes (postBatch, production goods receipts,
// batch payments, defect returns to the tailor). Nothing here writes a source record.
//
//   R1 (production_batch, id, posted), dated posted_at (Jakarta): Dr 1-1503 Barang dalam proses =
//        fabric consumed + accessories consumed + Σ cost lines / Cr 1-1501 kain (the batch's
//        fabric 'production' movements) · Cr 1-1502 aksesoris (its accessory 'production'
//        movements) · the service cost lines as a position change per payee (below). Fabric and
//        accessories stay inventory until consumed here (D-14).
//   R2 (goods_receipt_item, id, received), production receipt, dated received_at: Dr 1-1504 barang
//        jadi (the item's stock_movements value) · Dr 1-1506 cacat (its reject value) / Cr 1-1503.
//        Its reversal (goods_receipt_item, <reversal item id>, reversed) books the reversal item's
//        own (negated) values, posted only while the original has an active journal.
//   R3 (production_batch, id, wip_close), automatic [D-15], when the batch's receipt_status is
//        `received` or `closed`, dated the later of the close and the batch's last receipt/return:
//        the batch's remaining 1-1503 balance. `received` (finished normally: the ceil-rounding
//        residue) → 5-1201 Selisih biaya produksi (HPP), either sign. `closed` (short-closed early,
//        e.g. Haura beige L, 12 planned, 6 made) → 6-4102 Kerusakan & kehilangan persediaan
//        (operating expense, D-16), either sign. A reopen un-posts R3 (the runner reverses it); the
//        next close posts it again.
//   R4 (supplier_payment, id, paid), batch payment, dated paid_at: Cr the "Dibayar dari" account (v3,
//        books-from-october.md §4.2: 1-1201 / 1-1101 with that cash dimension, 3-1001 Modal pemilik
//        without one) + the position change; its void (supplier_payment, id, void) Dr the same + the
//        change. A payment without "Dibayar dari" dated on/after the posting start is
//        `paid_from_missing`, which holds that payee's later payments and R3 (other payees go on).
//   Legacy batches (v3, [Q-6]): a batch posted before 0025 (19 Oct 2026) put its output into stock
//        at posting (stock_movements ref_type 'production_batch_item'). That stock is treated as its
//        R2, (production_batch, id, legacy_stock) dated posted_at: Dr 1-1504 per movement, its exact
//        value / Cr 1-1503; R3 then settles the rounding rest as for any received batch.
//   R5 (defect_movement, id, return_out), defect returned to the tailor, dated occurred_at: Dr 1-1503
//        / Cr 1-1506 (back into process; the replacement receipt, R2, takes it out again). Its
//        reversal (defect_movement, <reversal row id>, return_out) mirrors it.
//
// Position rule for the service bill (the Session 7 rule, per payee of the batch): N = the payee's
// cost lines (from R1 on) − the payee's payments. After every step:
//   N > 0                   → 2-1102 Utang usaha jasa produksi (2-1103 when the lines have no payee)
//   N < 0, batch running    → 1-1601 Uang muka pembelian (paid before the batch was posted)
//   N < 0, production ended → 1-1402 Piutang klaim pemasok (ended = R3's step: received or closed)
// Each R1/R3/R4 journal holds only the change of those balances its step causes, so neither utang
// nor uang muka nor piutang klaim ever ends on the wrong side for a payee. Without a wrong side at
// stake a void comes out as the exact negation of its payment.
//
// Every R1, R2, R4 and R5 line is on inventory, advance, claim, utang or cash/bank (D-14 guard,
// PURCHASE_SIDE_JOURNAL_SOURCES). R3 is the one production journal that posts to 5-1201/6-4102, by
// decided policy (D-15), and is not a guarded source.
//
// Delivered-quantity costing (D-30, docs/plans/suppliers-goods-receipt.md §4.4, rule version 4). For
// a batch with costing_method 'delivered' (every batch still open on 2026-12-09 and every later one):
//   R1 accrues only the FIXED service lines; each variable (per-pcs) line is accrued per delivered pcs
//      instead: R2 adds (accepted + rejected) × rate per payee (Dr 1-1503 / the position change) and R5
//      takes qty × rate back out (a defect returned to the tailor is not paid twice), each a step of
//      the position replay, so 2-1102 = delivered × rate − paid at every step.
//   R3 (wip_close) is never posted. "Tutup batch" writes a production_batch_closings row; its journal
//      (production_batch, id, close:<seq>), dated closed_on: the revaluation of the batch's delivered
//      pcs to the final HPP as recorded per line (1-1504 in stock, 5-1101 sold, 1-1506 defects held,
//      6-4103 defects released), the rest of the batch's 1-1503 (W, every record created up to the
//      close) to 5-1201 (rounding; 6-4102 when nothing was delivered), Cr 1-1503 W, and the payees'
//      "production ended" position change. A reopen (production_batch, id, reopen:<seq>) books its own
//      recorded lines, the close's rest negated, Dr 1-1503 W, and the position change back; posted only
//      while its close has an active journal.
// A 'planned' batch (finished before 2026-12-09) keeps everything above, and its journals keep rule
// version 3, so their content hashes (and so the journals) never change.
//
// Cut-over (plan §2): a step dated before the posting start is replayed (so a December payment clears
// a November batch's utang, and R3 settles the whole batch) but not posted. A negation (R2's reversal,
// R4's void, R5's reversal) is posted only while its original has an active journal in the same set
// of books (`requiresActiveJournalFor`, the runner checks).

export const PRODUCTION_BATCH_SOURCE_TYPE = "production_batch";

export interface ProductionReceiptItemSnapshot {
  id: string;
  receiptNo: string;
  kind: "receipt" | "reversal";
  /** Jakarta day the goods arrived (for a reversal, the reversal's own received_at). */
  receivedAt: string;
  createdAt: Date;
  /** For a reversal item: the receipt item it negates. */
  reversesItemId: string | null;
  sku: string;
  qtyAccepted: number;
  qtyRejected: number;
  /** Σ stock_movements value (type production, ref goods_receipt_item = this item); null = none. */
  acceptedValue: number | null;
  /** Σ defect_movements value naming this item (the reject or its reversal); null = none. */
  rejectValue: number | null;
  /** The line's product (D-30: which per-pcs fee lines apply). Absent = no product-scoped line applies. */
  productId?: string | null;
}

export interface ProductionPaymentSnapshot {
  id: string;
  paymentNo: string;
  supplierId: string | null;
  supplierName: string | null;
  paidAt: string;
  createdAt: Date;
  amount: number;
  method: SupplierPaymentMethod;
  /** "Dibayar dari" (migration 0067); NULL = nobody chose yet. */
  paidFrom: PaidFromSource | null;
  voidedAt: Date | null;
}

/** One finished-goods row a legacy batch wrote at posting (stock_movements, type production,
 * ref_type production_batch_item). */
export interface ProductionLegacyStockSnapshot {
  movementId: string;
  sku: string;
  value: number;
}

export interface ProductionDefectReturnSnapshot {
  id: string;
  type: "return_out" | "reversal";
  reversesMovementId: string | null;
  occurredAt: string;
  createdAt: Date;
  /** Signed: negative for a return_out, positive for its reversal. */
  valueAmount: number;
  sku: string;
  /** Signed pcs: negative for a return_out, positive for its reversal (D-30 fee). Absent = 0. */
  qty?: number;
  productId?: string | null;
}

export interface ProductionCostLineSnapshot {
  supplierId: string | null;
  supplierName: string | null;
  total: number;
  /** D-30: a variable line is accrued per delivered pcs for a 'delivered' batch. Absent = fixed. */
  costType?: CostComponentType;
  /** The per-pcs rate of a variable line. */
  unitPrice?: number;
  /** "Berlaku untuk" (0047): null = every product of the batch. */
  productId?: string | null;
}

/** One line of a production_batch_closings row (migration 0077): signed rupiah per account. */
export interface ProductionClosingLineSnapshot {
  sku: string;
  deliveredQty: number;
  stockAmount: number;
  soldAmount: number;
  defectAmount: number;
  releasedAmount: number;
}

export interface ProductionClosingSnapshot {
  id: string;
  kind: ProductionBatchClosingKind;
  seq: number;
  /** For a reopen: the close it reverses. */
  reversesClosingId: string | null;
  closedOn: string;
  createdAt: Date;
  lines: ProductionClosingLineSnapshot[];
}

export interface ProductionBatchSnapshot {
  id: string;
  batchNo: string;
  status: ProductionBatchStatus;
  postedAt: Date | null;
  receiptStatus: ProductionReceiptStatus;
  /** The latest short-close stamp (kept after a reopen). */
  closedAt: Date | null;
  /** Σ −value of the batch's fabric 'production' movements (>= 0); null when it has none. */
  fabricConsumed: number | null;
  /** Σ −value of the batch's accessory 'production' movements (>= 0; 0 when none). */
  accessoryConsumed: number;
  costLines: ProductionCostLineSnapshot[];
  /** Stock added at posting by a release before goods receipts (migration 0025): such a batch's
   * output never went through R2; v3 posts it as the batch's R2 on the posting date [Q-6]. Empty for
   * every batch since 0025. */
  legacyStock: ProductionLegacyStockSnapshot[];
  receiptItems: ProductionReceiptItemSnapshot[];
  payments: ProductionPaymentSnapshot[];
  defectReturns: ProductionDefectReturnSnapshot[];
  /** Migration 0077. Absent = 'planned' (the rules before D-30). */
  costingMethod?: ProductionCostingMethod;
  /** Closes and reopens of a 'delivered' batch, in creation order. */
  closings?: ProductionClosingSnapshot[];
}

export function isDeliveredCosting(batch: Pick<ProductionBatchSnapshot, "costingMethod">): boolean {
  return batch.costingMethod === "delivered";
}

export interface PayeeAmount {
  supplierId: string | null;
  amount: number;
}

/** D-30: the per-pcs fee rates that apply to one product of the batch, per payee (Σ unit_price of the
 * variable lines for every product or for this one). Empty for a 'planned' batch (its fee was accrued
 * at posting). Payees in a fixed order (suppliers by id, the unattributed last). */
export function perPcsFeeRates(batch: Pick<ProductionBatchSnapshot, "costingMethod" | "costLines">, productId: string | null | undefined): PayeeAmount[] {
  if (!isDeliveredCosting(batch)) return [];
  const byPayee = new Map<string, PayeeAmount>();
  for (const line of batch.costLines) {
    if (line.costType !== "variable") continue;
    if (line.productId != null && line.productId !== productId) continue;
    const key = payeeKey(line.supplierId);
    const entry = byPayee.get(key) ?? { supplierId: line.supplierId, amount: 0 };
    entry.amount += line.unitPrice ?? 0;
    byPayee.set(key, entry);
  }
  return [...byPayee.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a < b ? -1 : a > b ? 1 : 0)).map(([, entry]) => entry);
}

/** The fee a number of delivered pcs (signed) earns, per payee. */
function feeFor(batch: ProductionBatchSnapshot, productId: string | null | undefined, pcs: number): PayeeAmount[] {
  if (pcs === 0) return [];
  return perPcsFeeRates(batch, productId)
    .map((rate) => ({ supplierId: rate.supplierId, amount: rate.amount * pcs }))
    .filter((fee) => fee.amount !== 0);
}

export function receiptItemFee(batch: ProductionBatchSnapshot, item: ProductionReceiptItemSnapshot): PayeeAmount[] {
  return feeFor(batch, item.productId, item.qtyAccepted + item.qtyRejected);
}

export function defectReturnFee(batch: ProductionBatchSnapshot, movement: ProductionDefectReturnSnapshot): PayeeAmount[] {
  return feeFor(batch, movement.productId, movement.qty ?? 0);
}

const sumAmounts = (amounts: readonly PayeeAmount[]) => amounts.reduce((sum, entry) => sum + entry.amount, 0);

/** The active close of a 'delivered' batch (its latest closing is a close), or null. */
export function activeClosing(batch: ProductionBatchSnapshot): ProductionClosingSnapshot | null {
  const closings = batch.closings ?? [];
  const last = closings[closings.length - 1];
  return last && last.kind === "close" ? last : null;
}

function closingTotals(closing: ProductionClosingSnapshot) {
  let adjustments = 0;
  let delivered = 0;
  for (const line of closing.lines) {
    adjustments += line.stockAmount + line.soldAmount + line.defectAmount + line.releasedAmount;
    delivered += line.deliveredQty;
  }
  return { adjustments, delivered };
}

/** The payee's key: the supplier, or "" for the lines nobody attributed. */
const payeeKey = (supplierId: string | null) => supplierId ?? "";

export function isEndedReceiptStatus(status: ProductionReceiptStatus): boolean {
  return status === "received" || status === "closed";
}

const laterDate = (a: string, b: string) => (a > b ? a : b);

/** The batch's cost moved into WIP at R1 (for a 'delivered' batch: without the per-pcs lines), or why
 * it cannot be known. */
export function batchCost(batch: ProductionBatchSnapshot): { fabric: number; accessory: number; services: number; total: number } | { issueCode: string; details: Record<string, unknown> } {
  if (batch.fabricConsumed === null) return { issueCode: "batch_consumption_missing", details: { batchNo: batch.batchNo } };
  // D-30: a 'delivered' batch accrues its variable lines per delivered pcs (R2/R5), not at posting.
  const delivered = isDeliveredCosting(batch);
  const services = batch.costLines.reduce((sum, line) => sum + (delivered && line.costType === "variable" ? 0 : line.total), 0);
  return { fabric: batch.fabricConsumed, accessory: batch.accessoryConsumed, services, total: batch.fabricConsumed + batch.accessoryConsumed + services };
}

/** A receipt item's stock values, or why they cannot be known (never guessed). */
function receiptValues(item: ProductionReceiptItemSnapshot): { finished: number; reject: number } | { issueCode: string; details: Record<string, unknown> } {
  if (item.qtyAccepted !== 0 && item.acceptedValue === null) return { issueCode: "receipt_value_missing", details: { goodsReceiptItemId: item.id, receiptNo: item.receiptNo, part: "accepted" } };
  if (item.qtyRejected !== 0 && item.rejectValue === null) return { issueCode: "receipt_value_missing", details: { goodsReceiptItemId: item.id, receiptNo: item.receiptNo, part: "rejected" } };
  return { finished: item.acceptedValue ?? 0, reject: item.rejectValue ?? 0 };
}

/** The Jakarta day production ended (R3's date), or null while the batch is still running. The
 * later of the close and the last receipt or return, so R3 always comes after what it settles. */
export function batchEndDate(batch: ProductionBatchSnapshot): string | null {
  if (batch.status !== "posted" || !batch.postedAt) return null;
  // D-30: only "Tutup batch" ends a 'delivered' batch (its active close's day).
  if (isDeliveredCosting(batch)) return activeClosing(batch)?.closedOn ?? null;
  if (!isEndedReceiptStatus(batch.receiptStatus)) return null;
  let date = jakartaDateOf(batch.postedAt);
  if (batch.receiptStatus === "closed" && batch.closedAt) date = laterDate(date, jakartaDateOf(batch.closedAt));
  for (const item of batch.receiptItems) date = laterDate(date, item.receivedAt);
  for (const movement of batch.defectReturns) date = laterDate(date, movement.occurredAt);
  return date;
}

/** The batch's 1-1503 balance from its own records as of the end of `asOf` (inclusive), before R3:
 * R1's cost − R2's values (net of reversals) + R5's returns (net of reversals). Null when a value is
 * unknown (an issue). Not dated: everything up to `asOf` counts. */
export function batchWipBeforeClose(batch: ProductionBatchSnapshot, asOf: string | null = null, createdUpTo: Date | null = null): number | null {
  if (batch.status !== "posted" || !batch.postedAt) return 0;
  if (asOf !== null && jakartaDateOf(batch.postedAt) > asOf) return 0;
  const cost = batchCost(batch);
  if ("issueCode" in cost) return null;
  let wip = cost.total;
  const counts = (date: string, createdAt: Date) => (asOf === null || date <= asOf) && (createdUpTo === null || createdAt.getTime() <= createdUpTo.getTime());
  // A legacy batch's at-posting stock left WIP on the posting day, which is already <= asOf here.
  for (const stock of batch.legacyStock) wip -= stock.value;
  for (const item of batch.receiptItems) {
    if (!counts(item.receivedAt, item.createdAt)) continue;
    const values = receiptValues(item);
    if ("issueCode" in values) return null;
    wip += sumAmounts(receiptItemFee(batch, item)) - values.finished - values.reject;
  }
  for (const movement of batch.defectReturns) {
    if (!counts(movement.occurredAt, movement.createdAt)) continue;
    wip += sumAmounts(defectReturnFee(batch, movement)) - movement.valueAmount;
  }
  return wip;
}

/** D-30: the batch's 1-1503 a close credits (and its reopen debits back): every record created up to
 * the close. Earlier closes and reopens cancel out, so they play no part. */
export function batchWipAtClosing(batch: ProductionBatchSnapshot, close: ProductionClosingSnapshot): number | null {
  return batchWipBeforeClose(batch, null, close.createdAt);
}

/** D-30: what a close books as the rest of 1-1503 (its rounding), or null when W is unknown. */
export function closingResidual(batch: ProductionBatchSnapshot, close: ProductionClosingSnapshot): number | null {
  const wip = batchWipAtClosing(batch, close);
  return wip === null ? null : wip - closingTotals(close).adjustments;
}

/** The batch's work in progress as the app's records say it is at the end of `asOf`: 0 once
 * production ended on or before that day (R3 settled the rest), else batchWipBeforeClose. */
export function batchWipAsOf(batch: ProductionBatchSnapshot, asOf: string): number | null {
  if (isDeliveredCosting(batch)) {
    let wip = batchWipBeforeClose(batch, asOf);
    const byId = new Map((batch.closings ?? []).map((closing) => [closing.id, closing]));
    for (const closing of batch.closings ?? []) {
      if (wip === null || closing.closedOn > asOf) continue;
      const close = closing.kind === "close" ? closing : closing.reversesClosingId ? byId.get(closing.reversesClosingId) : undefined;
      const atClose = close ? batchWipAtClosing(batch, close) : null;
      wip = atClose === null ? null : closing.kind === "close" ? wip - atClose : wip + atClose;
    }
    return wip;
  }
  const end = batchEndDate(batch);
  if (end !== null && end <= asOf) return 0;
  return batchWipBeforeClose(batch, asOf);
}

/** Per-payee balances on the three position accounts, at most one non-zero per payee. */
interface PayeePosition {
  supplierId: string | null;
  payable: number;
  advance: number;
  claim: number;
}

export interface PositionChange {
  supplierId: string | null;
  /** Credit-positive for payable, debit-positive for advance and claim. */
  payable: number;
  advance: number;
  claim: number;
}

type Step =
  | { kind: "post"; date: string; ts: number; id: string }
  | { kind: "receipt"; date: string; ts: number; id: string; fee: PayeeAmount[] }
  | { kind: "reopen"; date: string; ts: number; id: string }
  | { kind: "return"; date: string; ts: number; id: string; fee: PayeeAmount[] }
  | { kind: "payment"; date: string; ts: number; id: string; payment: ProductionPaymentSnapshot }
  | { kind: "payment_void"; date: string; ts: number; id: string; payment: ProductionPaymentSnapshot }
  | { kind: "close"; date: string; ts: number; id: string }
  | { kind: "end"; date: string; ts: number; id: string };

// A reopen sorts before a return written in the same transaction (a return re-opens a closed batch).
const STEP_RANK: Record<Step["kind"], number> = { post: 0, receipt: 1, reopen: 2, return: 3, payment: 4, payment_void: 5, close: 6, end: 7 };

function compareSteps(a: Step, b: Step): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (STEP_RANK[a.kind] !== STEP_RANK[b.kind]) return STEP_RANK[a.kind] - STEP_RANK[b.kind];
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function productionStepKey(kind: Step["kind"], id: string): string {
  return `${kind}:${id}`;
}

export interface ProductionChainResult {
  /** The position changes of every replayed step, by productionStepKey. */
  steps: Map<string, PositionChange[]>;
  /** The batch's position after the last step, per payee. */
  positions: PayeePosition[];
  /** The first step the whole chain stopped at (every later step is blocked). */
  blocked: { stepKey: string; issueCode: string; details: Record<string, unknown> } | null;
  blockedStepKeys: Set<string>;
  /** Steps held by one payee's issue (paid_from_missing): that payee's later payments and the end
   * step, with the issue that holds each. Other payees' steps go on. */
  heldSteps: Map<string, { issueCode: string; details: Record<string, unknown> }>;
}

/** The service bill's replay (exported for tests). The end step's own WIP rest is not part of it.
 * `postingStartDate`: a payment dated on/after it without "Dibayar dari" holds its payee (see
 * heldSteps); without it (the reconciliation's balance replay) no payment is held. */
export function replayProductionChain(batch: ProductionBatchSnapshot, postingStartDate?: string): ProductionChainResult {
  const steps: Step[] = [];
  const posted = batch.status === "posted" && batch.postedAt !== null;
  if (posted && batch.postedAt) steps.push({ kind: "post", date: jakartaDateOf(batch.postedAt), ts: batch.postedAt.getTime(), id: batch.id });
  for (const payment of batch.payments) {
    steps.push({ kind: "payment", date: payment.paidAt, ts: payment.createdAt.getTime(), id: payment.id, payment });
    if (payment.voidedAt) {
      const ts = Math.max(payment.voidedAt.getTime(), payment.createdAt.getTime());
      steps.push({ kind: "payment_void", date: laterDate(jakartaDateOf(payment.voidedAt), payment.paidAt), ts, id: payment.id, payment });
    }
  }
  if (isDeliveredCosting(batch)) {
    // D-30: the per-pcs fee follows delivered pcs, and only a close ends production.
    if (posted) {
      for (const item of batch.receiptItems) steps.push({ kind: "receipt", date: item.receivedAt, ts: item.createdAt.getTime(), id: item.id, fee: receiptItemFee(batch, item) });
      for (const movement of batch.defectReturns) steps.push({ kind: "return", date: movement.occurredAt, ts: movement.createdAt.getTime(), id: movement.id, fee: defectReturnFee(batch, movement) });
      for (const closing of batch.closings ?? []) steps.push({ kind: closing.kind, date: closing.closedOn, ts: closing.createdAt.getTime(), id: closing.id });
    }
  } else {
    const end = batchEndDate(batch);
    // The end step sorts after everything dated on its day (its timestamp is the day's last instant).
    if (end !== null) steps.push({ kind: "end", date: end, ts: Number.MAX_SAFE_INTEGER, id: batch.id });
  }
  steps.sort(compareSteps);

  const result: ProductionChainResult = { steps: new Map(), positions: [], blocked: null, blockedStepKeys: new Set(), heldSteps: new Map() };
  const heldPayees = new Map<string, { issueCode: string; details: Record<string, unknown> }>();
  const hold = (key: string, issue: { issueCode: string; details: Record<string, unknown> }) => {
    result.heldSteps.set(key, issue);
    result.blockedStepKeys.add(key);
  };
  const net = new Map<string, number>();
  const balances = new Map<string, PayeePosition>();
  let ended = false;

  const positionOf = (supplierId: string | null): PayeePosition => {
    const key = payeeKey(supplierId);
    let position = balances.get(key);
    if (!position) {
      position = { supplierId, payable: 0, advance: 0, claim: 0 };
      balances.set(key, position);
    }
    return position;
  };
  /** Re-places every payee touched (or all, on a status change) and returns what moved, in a fixed
   * order (suppliers by id, the unattributed lines last) so the journal's lines, and so its content
   * hash, never depend on the order the database returned the cost lines in. */
  const settle = (keys: Iterable<string>): PositionChange[] => {
    const changes: PositionChange[] = [];
    const sorted = [...new Set(keys)].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a < b ? -1 : a > b ? 1 : 0));
    for (const key of sorted) {
      const current = balances.get(key);
      if (!current) continue;
      const n = net.get(key) ?? 0;
      const next = n >= 0 ? { payable: n, advance: 0, claim: 0 } : ended ? { payable: 0, advance: 0, claim: -n } : { payable: 0, advance: -n, claim: 0 };
      const change = { supplierId: current.supplierId, payable: next.payable - current.payable, advance: next.advance - current.advance, claim: next.claim - current.claim };
      Object.assign(current, next);
      if (change.payable !== 0 || change.advance !== 0 || change.claim !== 0) changes.push(change);
    }
    return changes;
  };
  const add = (supplierId: string | null, amount: number) => {
    positionOf(supplierId);
    const key = payeeKey(supplierId);
    net.set(key, (net.get(key) ?? 0) + amount);
    return key;
  };

  for (const step of steps) {
    const key = productionStepKey(step.kind, step.id);
    if (result.blocked) {
      result.blockedStepKeys.add(key);
      continue;
    }
    switch (step.kind) {
      case "post": {
        const cost = batchCost(batch);
        if ("issueCode" in cost) {
          result.blocked = { stepKey: key, issueCode: cost.issueCode, details: cost.details };
          result.blockedStepKeys.add(key);
          break;
        }
        const touched = new Set<string>();
        const delivered = isDeliveredCosting(batch);
        for (const line of batch.costLines) {
          if (delivered && line.costType === "variable") continue;
          touched.add(add(line.supplierId, line.total));
        }
        result.steps.set(key, settle(touched));
        break;
      }
      case "payment": {
        const held = heldPayees.get(payeeKey(step.payment.supplierId));
        if (held) {
          hold(key, held);
          break;
        }
        if (step.payment.paidFrom === null && postingStartDate !== undefined && step.payment.paidAt >= postingStartDate) {
          const issue = {
            issueCode: PAID_FROM_MISSING_ISSUE,
            details: { recordType: SUPPLIER_PAYMENT_SOURCE_TYPE, paymentNo: step.payment.paymentNo, paidAt: step.payment.paidAt, documentNo: batch.batchNo },
          };
          heldPayees.set(payeeKey(step.payment.supplierId), issue);
          hold(key, issue);
          break;
        }
        result.steps.set(key, settle([add(step.payment.supplierId, -step.payment.amount)]));
        break;
      }
      case "payment_void": {
        const held = heldPayees.get(payeeKey(step.payment.supplierId));
        if (held) {
          hold(key, held);
          break;
        }
        result.steps.set(key, settle([add(step.payment.supplierId, step.payment.amount)]));
        break;
      }
      case "receipt":
      case "return": {
        // Blocked with the chain when posting was (R1 must come first), never held by a payee.
        result.steps.set(key, settle(step.fee.map((fee) => add(fee.supplierId, fee.amount))));
        break;
      }
      case "end":
      case "close":
      case "reopen": {
        const [held] = heldPayees.values();
        if (held) {
          hold(key, held);
          break;
        }
        ended = step.kind !== "reopen";
        result.steps.set(key, settle([...balances.keys()]));
        break;
      }
    }
  }
  result.positions = [...balances.values()];
  return result;
}

interface ProductionAccounts {
  wip: string;
  fabric: string;
  accessory: string;
  finished: string;
  defect: string;
  advance: string;
  claim: string;
}

function productionAccounts(context: PostingContext): ProductionAccounts {
  return {
    wip: systemAccount(context, "inventory.wip"),
    fabric: systemAccount(context, "inventory.fabric"),
    accessory: systemAccount(context, "inventory.accessory"),
    finished: systemAccount(context, "inventory.finished_goods"),
    defect: systemAccount(context, "inventory.defect"),
    advance: systemAccount(context, "prepaid.purchase_advance"),
    claim: systemAccount(context, "receivable.supplier_claim"),
  };
}

function payableAccount(context: PostingContext, supplierId: string | null): string {
  return supplierId
    ? mappedAccount(context, "supplier_payable.kind.service", "unmapped_supplier_payable", { targetType: "production_batch" })
    : mappedAccount(context, "supplier_payable.kind.no_supplier", "unmapped_supplier_payable", { targetType: "production_batch" });
}

/** A signed amount as one line: positive = debit, negative = credit, zero = no line. */
function signedLine(accountCode: string, debitPositive: number, extra: Partial<JournalLineDraft> = {}): JournalLineDraft[] {
  if (debitPositive === 0) return [];
  return [{ accountCode, debit: Math.max(debitPositive, 0), credit: Math.max(-debitPositive, 0), ...extra }];
}

function positionLines(context: PostingContext, accounts: ProductionAccounts, changes: readonly PositionChange[], cashAccountCode: string | null): JournalLineDraft[] {
  return changes.flatMap((change) => {
    const dims = { supplierId: change.supplierId, ...(cashAccountCode ? { cashAccountCode } : {}) };
    return [
      ...signedLine(payableAccount(context, change.supplierId), -change.payable, dims),
      ...signedLine(accounts.advance, change.advance, dims),
      ...signedLine(accounts.claim, change.claim, dims),
    ];
  });
}

/** Debits first, then credits, each in the order built; no lines = nothing to post. */
function journalOf(description: string, lines: JournalLineDraft[]): PostingOutcome {
  const ordered = [...lines.filter((line) => line.debit > 0), ...lines.filter((line) => line.credit > 0)];
  return ordered.length === 0 ? { kind: "none" } : { kind: "journal", description, lines: ordered };
}

export const PRODUCTION_CHAIN_RULE_VERSION = 4;
/** The version a 'planned' batch's journals keep (D-30 changed nothing for them). */
const PLANNED_COSTING_RULE_VERSION = 3;

/** Every posting event of one production batch: R1 and R4 in chain order, R2, R5, then the
 * negations (so an original posted in this run is active before its negation is checked), then R3. */
export function productionChainEvents(batch: ProductionBatchSnapshot, context: PostingContext): PostingEvent[] {
  const chain = replayProductionChain(batch, context.postingStartDate);
  const beforeStart = (date: string) => date < context.postingStartDate;
  const originals: PostingEvent[] = [];
  const negations: PostingEvent[] = [];
  const memo = batch.batchNo;
  const key = {
    batch: (event: string): PostingKey => ({ sourceType: PRODUCTION_BATCH_SOURCE_TYPE, sourceId: batch.id, sourceEvent: event }),
    receipt: (id: string, event: "received" | "reversed"): PostingKey => ({ sourceType: GOODS_RECEIPT_ITEM_SOURCE_TYPE, sourceId: id, sourceEvent: event }),
    payment: (id: string, event: "paid" | "void"): PostingKey => ({ sourceType: SUPPLIER_PAYMENT_SOURCE_TYPE, sourceId: id, sourceEvent: event }),
    returnOut: (id: string): PostingKey => ({ sourceType: DEFECT_MOVEMENT_SOURCE_TYPE, sourceId: id, sourceEvent: "return_out" }),
  };
  const blockedIssue = (stepKey?: string): PostingOutcome => {
    const held = stepKey ? chain.heldSteps.get(stepKey) : undefined;
    if (held) return { kind: "issue", issueCode: held.issueCode, details: { ...held.details, blockedStep: stepKey } };
    const blocked = chain.blocked;
    if (!blocked) return { kind: "issue", issueCode: "production_chain_inconsistent", details: { batchNo: batch.batchNo } };
    return { kind: "issue", issueCode: blocked.issueCode, details: { ...blocked.details, blockedStep: blocked.stepKey } };
  };
  const changesOf = (kind: Step["kind"], id: string): PositionChange[] | null => {
    const stepKey = productionStepKey(kind, id);
    if (chain.blockedStepKeys.has(stepKey)) return null;
    return chain.steps.get(stepKey) ?? null;
  };

  // R1.
  if (batch.status === "posted" && batch.postedAt) {
    const postDate = jakartaDateOf(batch.postedAt);
    let outcome: PostingOutcome;
    if (beforeStart(postDate)) outcome = { kind: "none" };
    else {
      const changes = changesOf("post", batch.id);
      const cost = batchCost(batch);
      outcome =
        changes === null || "issueCode" in cost
          ? blockedIssue()
          : resolveOrIssue(() => {
              const accounts = productionAccounts(context);
              return journalOf(`Posting batch produksi ${batch.batchNo}`, [
                ...signedLine(accounts.wip, cost.total, { memo }),
                ...signedLine(accounts.fabric, -cost.fabric, { memo }),
                ...signedLine(accounts.accessory, -cost.accessory, { memo }),
                ...positionLines(context, accounts, changes, null),
              ]);
            });
    }
    originals.push({ key: key.batch("posted"), sourceDate: postDate, outcome });

    // A legacy batch's at-posting stock, as its R2 [Q-6]. Held while R1 has no active journal (an
    // issue on R1, e.g. an unmapped account, must never leave 1-1503 credited without its debit);
    // R1 is emitted first, so both post in the same run. Not a negation, hence across books.
    if (batch.legacyStock.length > 0) {
      const legacyOutcome: PostingOutcome = beforeStart(postDate)
        ? { kind: "none" }
        : changesOf("post", batch.id) === null
          ? blockedIssue()
          : resolveOrIssue(() => {
            const accounts = productionAccounts(context);
            const total = batch.legacyStock.reduce((sum, stock) => sum + stock.value, 0);
            return journalOf(`Barang jadi batch ${batch.batchNo} (ditambah saat posting, cara lama)`, [
              ...batch.legacyStock.flatMap((stock) => signedLine(accounts.finished, stock.value, { memo: `${batch.batchNo} ${stock.sku}` })),
              ...signedLine(accounts.wip, -total, { memo }),
            ]);
          });
      originals.push({ key: key.batch("legacy_stock"), sourceDate: postDate, outcome: legacyOutcome, requiresActiveJournalFor: key.batch("posted"), requiresActiveJournalAcrossBooks: true });
    }
  }

  // R4 and its void.
  for (const payment of batch.payments) {
    const payee = payment.supplierName ?? "tanpa pemasok";
    const paymentOutcome = (kind: "payment" | "payment_void", description: string): PostingOutcome => {
      const changes = changesOf(kind, payment.id);
      if (changes === null) return blockedIssue(productionStepKey(kind, payment.id));
      return resolveOrIssue(() => {
        const accounts = productionAccounts(context);
        const funding = paidFromSide(payment.paidFrom, context, { recordType: SUPPLIER_PAYMENT_SOURCE_TYPE, paymentNo: payment.paymentNo, paidAt: payment.paidAt, documentNo: batch.batchNo });
        const cashSide = kind === "payment" ? -payment.amount : payment.amount;
        const cashDims = funding.cashAccountCode ? { cashAccountCode: funding.cashAccountCode } : {};
        return journalOf(description, [
          ...signedLine(funding.accountCode, cashSide, { supplierId: payment.supplierId, ...cashDims }),
          ...positionLines(context, accounts, changes, funding.cashAccountCode),
        ]);
      });
    };
    originals.push({
      key: key.payment(payment.id, "paid"),
      sourceDate: payment.paidAt,
      outcome: beforeStart(payment.paidAt) ? { kind: "none" } : paymentOutcome("payment", `Pembayaran produksi ${batch.batchNo} ke ${payee} (${payment.paymentNo})`),
    });
    if (payment.voidedAt) {
      negations.push({
        key: key.payment(payment.id, "void"),
        sourceDate: jakartaDateOf(payment.voidedAt),
        outcome: paymentOutcome("payment_void", `Pembatalan pembayaran ${payment.paymentNo}`),
        requiresActiveJournalFor: key.payment(payment.id, "paid"),
      });
    }
  }

  // R2 and its reversal. D-30: plus the per-pcs fee the item earns (a step of the position replay).
  const delivered = isDeliveredCosting(batch);
  for (const item of batch.receiptItems) {
    const values = receiptValues(item);
    const fee = sumAmounts(receiptItemFee(batch, item));
    const feeChanges = delivered ? changesOf("receipt", item.id) : [];
    const outcome: PostingOutcome =
      "issueCode" in values
        ? { kind: "issue", issueCode: values.issueCode, details: values.details }
        : feeChanges === null
          ? blockedIssue(productionStepKey("receipt", item.id))
          : resolveOrIssue(() => {
            const accounts = productionAccounts(context);
            const itemMemo = `${batch.batchNo} ${item.sku}`;
            const description =
              item.kind === "receipt"
                ? `Penerimaan ${item.receiptNo} hasil produksi ${batch.batchNo}: ${item.sku}`
                : `Pembatalan penerimaan (${item.receiptNo}) hasil produksi ${batch.batchNo}: ${item.sku}`;
            return journalOf(description, [
              ...signedLine(accounts.finished, values.finished, { memo: itemMemo }),
              ...signedLine(accounts.defect, values.reject, { memo: `${itemMemo} (cacat)` }),
              ...signedLine(accounts.wip, fee - (values.finished + values.reject), { memo: itemMemo }),
              ...positionLines(context, accounts, feeChanges, null),
            ]);
          });
    if (item.kind === "receipt") {
      originals.push({ key: key.receipt(item.id, "received"), sourceDate: item.receivedAt, outcome: beforeStart(item.receivedAt) ? { kind: "none" } : outcome });
    } else {
      negations.push({
        key: key.receipt(item.id, "reversed"),
        sourceDate: item.receivedAt,
        outcome: item.reversesItemId ? outcome : { kind: "issue", issueCode: "receipt_reversal_unmatched", details: { goodsReceiptItemId: item.id, receiptNo: item.receiptNo } },
        ...(item.reversesItemId ? { requiresActiveJournalFor: key.receipt(item.reversesItemId, "received") } : {}),
      });
    }
  }

  // R5 and its reversal.
  for (const movement of batch.defectReturns) {
    const fee = sumAmounts(defectReturnFee(batch, movement));
    const feeChanges = delivered ? changesOf("return", movement.id) : [];
    const outcome: PostingOutcome = feeChanges === null ? blockedIssue(productionStepKey("return", movement.id)) : resolveOrIssue(() => {
      const accounts = productionAccounts(context);
      const description =
        movement.type === "return_out"
          ? `Retur barang cacat ke penjahit, batch ${batch.batchNo}: ${movement.sku}`
          : `Pembatalan retur barang cacat ke penjahit, batch ${batch.batchNo}: ${movement.sku}`;
      // valueAmount is the defect ledger's own signed value: a return takes it out of 1-1506.
      // D-30: the fee the returned pcs had earned goes back out of WIP and the payee's position.
      return journalOf(description, [
        ...signedLine(accounts.wip, fee - movement.valueAmount, { memo: `${batch.batchNo} ${movement.sku}` }),
        ...signedLine(accounts.defect, movement.valueAmount, { memo: `${batch.batchNo} ${movement.sku} (cacat)` }),
        ...positionLines(context, accounts, feeChanges, null),
      ]);
    });
    if (movement.type === "return_out") {
      originals.push({ key: key.returnOut(movement.id), sourceDate: movement.occurredAt, outcome: beforeStart(movement.occurredAt) ? { kind: "none" } : outcome });
    } else if (movement.reversesMovementId) {
      negations.push({ key: key.returnOut(movement.id), sourceDate: movement.occurredAt, outcome, requiresActiveJournalFor: key.returnOut(movement.reversesMovementId) });
    }
  }

  const events = [...originals, ...negations];

  // D-30 closes and reopens of a 'delivered' batch.
  if (delivered && batch.status === "posted" && batch.postedAt) {
    const byId = new Map((batch.closings ?? []).map((closing) => [closing.id, closing]));
    for (const closing of batch.closings ?? []) {
      const close = closing.kind === "close" ? closing : closing.reversesClosingId ? byId.get(closing.reversesClosingId) : undefined;
      const closeKey = (seq: number) => key.batch(`close:${seq}`);
      let outcome: PostingOutcome;
      const changes = changesOf(closing.kind, closing.id);
      const wip = close ? batchWipAtClosing(batch, close) : null;
      const residual = close ? closingResidual(batch, close) : null;
      if (!close) outcome = { kind: "issue", issueCode: "production_closing_unmatched", details: { batchNo: batch.batchNo, seq: closing.seq } };
      else if (changes === null) outcome = blockedIssue(productionStepKey(closing.kind, closing.id));
      else if (wip === null || residual === null) outcome = { kind: "issue", issueCode: "receipt_value_missing", details: { batchNo: batch.batchNo, blockedStep: `${closing.kind}:${closing.seq}` } };
      else {
        const sign = closing.kind === "close" ? 1 : -1;
        const nothingDelivered = closingTotals(close).delivered <= 0;
        outcome = resolveOrIssue(() => {
          const accounts = productionAccounts(context);
          const sum = (pick: (line: ProductionClosingLineSnapshot) => number) => closing.lines.reduce((total, line) => total + pick(line), 0);
          const restAccount = nothingDelivered ? systemAccount(context, "expense.inventory_loss") : systemAccount(context, "cogs.production_variance");
          const description =
            closing.kind === "close"
              ? `Penyesuaian HPP akhir batch ${batch.batchNo} (tutup batch)`
              : `Pembatalan penyesuaian HPP akhir batch ${batch.batchNo} (batch dibuka kembali)`;
          return journalOf(description, [
            ...closing.lines.flatMap((line) => signedLine(accounts.finished, line.stockAmount, { memo: `${batch.batchNo} ${line.sku}` })),
            ...closing.lines.flatMap((line) => signedLine(accounts.defect, line.defectAmount, { memo: `${batch.batchNo} ${line.sku} (cacat)` })),
            ...signedLine(systemAccount(context, "cogs.finished_goods"), sum((line) => line.soldAmount), { memo }),
            ...signedLine(systemAccount(context, "expense.defect_release"), sum((line) => line.releasedAmount), { memo }),
            ...signedLine(restAccount, sign * residual, { memo }),
            ...signedLine(accounts.wip, -sign * wip, { memo }),
            ...positionLines(context, accounts, changes, null),
          ]);
        });
      }
      const event: PostingEvent = {
        key: key.batch(`${closing.kind}:${closing.seq}`),
        sourceDate: closing.closedOn,
        outcome: beforeStart(closing.closedOn) ? { kind: "none" } : outcome,
        ...(closing.kind === "reopen" ? { requiresActiveJournalFor: closeKey(closing.seq) } : {}),
      };
      events.push(event);
    }
  }

  // R3, for a posted batch only. "none" while running (reverses an R3 a reopen left behind), and
  // always for a 'delivered' batch (its close journal above settles WIP).
  if (batch.status === "posted" && batch.postedAt) {
    const end = delivered ? null : batchEndDate(batch);
    let outcome: PostingOutcome = { kind: "none" };
    let sourceDate = jakartaDateOf(batch.postedAt);
    if (end !== null) {
      sourceDate = end;
      if (!beforeStart(end)) {
        const changes = changesOf("end", batch.id);
        const rest = batchWipBeforeClose(batch);
        if (changes === null) outcome = blockedIssue(productionStepKey("end", batch.id));
        else if (rest === null) outcome = { kind: "issue", issueCode: "receipt_value_missing", details: { batchNo: batch.batchNo, blockedStep: "wip_close" } };
        else {
          const closedEarly = batch.receiptStatus === "closed";
          outcome = resolveOrIssue(() => {
            const accounts = productionAccounts(context);
            const restAccount = closedEarly ? systemAccount(context, "expense.inventory_loss") : systemAccount(context, "cogs.production_variance");
            const description = closedEarly
              ? `Sisa biaya batch ${batch.batchNo} yang ditutup lebih awal`
              : `Selisih pembulatan biaya batch ${batch.batchNo} yang selesai`;
            return journalOf(description, [
              ...signedLine(restAccount, rest, { memo }),
              ...signedLine(accounts.wip, -rest, { memo }),
              ...positionLines(context, accounts, changes, null),
            ]);
          });
        }
      }
    }
    events.push({ key: key.batch("wip_close"), sourceDate, outcome });
  }
  // A 'planned' batch's journals keep the version they were posted under (their lines never change).
  return delivered ? events : events.map((event) => ({ ...event, ruleVersion: PLANNED_COSTING_RULE_VERSION }));
}

export const productionChainRule: PostingRule<ProductionBatchSnapshot> = {
  name: "production_chain",
  // 2: supersedes the Session 2 batch-payment journals (rule supplier_payment v1, "without chain"),
  // so every R4/void is re-derived on the position rule (reverse + repost; a closed month's
  // difference lands in the first open month, D-23).
  // 3: "Dibayar dari" on R4 and legacy batches posted (books-from-october.md §4.2, §4.4). On prod
  // no production-chain journal exists yet; on dev each is re-derived inside open months.
  // 4: D-30 delivered-quantity costing. Only a 'delivered' batch's journals carry 4; a 'planned'
  // batch's keep 3 (PostingEvent.ruleVersion), so nothing finished before 2026-12-09 is re-derived.
  ruleVersion: PRODUCTION_CHAIN_RULE_VERSION,
  events: productionChainEvents,
};
