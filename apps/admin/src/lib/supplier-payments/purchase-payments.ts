import "server-only";
import { eq } from "drizzle-orm";
import { purchaseItems, purchases, supplierPayments, suppliers, type PurchaseStatus, type PaidFromSource, type SupplierPaymentMethod } from "@ammari/db/schema";
import { mapPaidFromWriteError } from "@/lib/paid-from/db-errors";
import { ActionError } from "@/lib/errors";
import { defaultDb, type Database } from "@/lib/db";
import { getLineQuantities, lockPurchaseForUpdate } from "@/lib/purchases/queries";
import {
  assertAmountAllowed,
  assertPaidAt,
  assertPaidFrom,
  insertSupplierPayment,
  listSupplierPayments,
  normalizeNote,
  PAYMENT_MESSAGES,
  type SupplierPaymentRow,
} from "./payment-records";
import { getPurchasePaymentAmounts } from "./purchase-paid";
import { purchasePaymentSummary, summarizePayment, type PaymentSummary } from "./status";
import type { StoredPrivateFile } from "./store-upload";

// Supplier payments against a purchase document (docs/plans/purchase-payments.md §8, session S3).
// Append-only: a payment is never edited or deleted, only voided once with a reason (P6; the 0038
// triggers are the backstop). The supplier's notas are record_attachments (lib/attachments,
// books-from-october.md S9).
//
// Lock order inside every write (plan §4.6, §5.7): the purchase row FIRST (the same lock edits,
// receipts, returns and closing take, so the balance cap is never a check-then-write race), then
// nextDocumentNumber's advisory lock, then the inserts. The private_files row is inserted only
// after the cap check, never in a separate transaction: rows are undeletable, so an orphan
// row could never be cleaned up.

// ---------- Summary ----------

type PurchaseForSummary = Pick<typeof purchases.$inferSelect, "id" | "status">;

/** §3.1 for one purchase: tagihan from its lines (a closed document only for what was settled,
 * A1), paid from its non-voided payments. A writer deciding on it must hold the row lock. */
export async function computePurchasePaymentSummary(purchase: PurchaseForSummary, db: Database = defaultDb): Promise<PaymentSummary> {
  const [lines, payments] = await Promise.all([
    db
      .select({ id: purchaseItems.id, qtyOrdered: purchaseItems.qtyOrdered, totalAmount: purchaseItems.totalAmount })
      .from(purchaseItems)
      .where(eq(purchaseItems.purchaseId, purchase.id)),
    getPurchasePaymentAmounts(purchase.id, db),
  ]);
  // Settled quantities matter only for a short-closed document.
  const quantities = purchase.status === "closed" ? await getLineQuantities(purchase.id, db) : new Map<string, { settled: number }>();
  return purchasePaymentSummary(
    purchase.status,
    lines.map((line) => ({ qtyOrdered: line.qtyOrdered, totalAmount: line.totalAmount, qtySettled: quantities.get(line.id)?.settled ?? 0 })),
    payments,
  );
}

export async function getPurchasePaymentSummary(purchaseId: string, db: Database = defaultDb): Promise<PaymentSummary | null> {
  const [purchase] = await db.select({ id: purchases.id, status: purchases.status }).from(purchases).where(eq(purchases.id, purchaseId)).limit(1);
  return purchase ? computePurchasePaymentSummary(purchase, db) : null;
}

/** What closing the document now would leave due, for the close dialog's "Lebih bayar" warning
 * (§3.1: closing is about goods, so it is still allowed). `null` when closing would not overpay. */
export async function overpaidIfClosed(
  purchaseId: string,
  closingStatus: Extract<PurchaseStatus, "closed" | "cancelled">,
  db: Database = defaultDb,
): Promise<number | null> {
  const summary = await computePurchasePaymentSummary({ id: purchaseId, status: closingStatus }, db);
  return summary.overpaid > 0 ? summary.overpaid : null;
}

export async function purchaseExists(purchaseId: string, db: Database = defaultDb): Promise<boolean> {
  const [row] = await db.select({ id: purchases.id }).from(purchases).where(eq(purchases.id, purchaseId)).limit(1);
  return row !== undefined;
}

// ---------- Validation ----------

export interface RecordPurchasePaymentInput {
  purchaseId: string;
  /** Asia/Jakarta calendar date, YYYY-MM-DD. */
  paidAt: string;
  amount: number;
  method: SupplierPaymentMethod;
  /** "Dibayar dari" (books-from-october.md §7.1): required, never defaulted. */
  paidFrom: PaidFromSource;
  note?: string | null;
}

/** The read-only pre-check the action runs BEFORE processing and storing the proof (§5.7), so a
 * payment that would be refused anyway rarely leaves an unreferenced object behind. Not a guard:
 * recordPurchasePayment re-checks everything under the lock. */
export async function precheckPurchasePayment(input: RecordPurchasePaymentInput, db: Database = defaultDb): Promise<void> {
  assertPaidAt(input.paidAt);
  assertPaidFrom(input.paidFrom, input.paidAt, input.method);
  normalizeNote(input.note);
  const [purchase] = await db.select({ id: purchases.id, status: purchases.status }).from(purchases).where(eq(purchases.id, input.purchaseId)).limit(1);
  if (!purchase) throw new ActionError(PAYMENT_MESSAGES.purchaseNotFound);
  if (purchase.status === "cancelled") throw new ActionError(PAYMENT_MESSAGES.cancelled);
  assertAmountAllowed(input.amount, await computePurchasePaymentSummary(purchase, db));
}

// ---------- Writes ----------

/** §8 recordSupplierPayment for a purchase. `file` was already processed and stored (§5.7); its
 * row is inserted here, in the same transaction as the payment. */
export async function recordPurchasePayment(
  input: RecordPurchasePaymentInput,
  file: StoredPrivateFile,
  actorStaffUserId: string,
  db: Database = defaultDb,
  firstAttachmentDescription?: string,
) {
  assertPaidAt(input.paidAt);
  assertPaidFrom(input.paidFrom, input.paidAt, input.method);
  const note = normalizeNote(input.note);

  const write = db.transaction(async (tx) => {
    const purchase = await lockPurchaseForUpdate(tx, input.purchaseId);
    if (!purchase) throw new ActionError(PAYMENT_MESSAGES.purchaseNotFound);
    if (purchase.status === "cancelled") throw new ActionError(PAYMENT_MESSAGES.cancelled);
    const before = await computePurchasePaymentSummary(purchase, tx);
    assertAmountAllowed(input.amount, before);

    const [supplier] = await tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, purchase.supplierId));
    if (!supplier) throw new Error(`supplier ${purchase.supplierId} of purchase ${purchase.id} not found`);
    const payment = await insertSupplierPayment(
      tx,
      {
        target: { type: "purchase", purchaseId: purchase.id },
        supplierId: purchase.supplierId,
        supplierName: supplier.name,
        paidAt: input.paidAt,
        amount: input.amount,
        method: input.method,
        paidFrom: input.paidFrom,
        note,
      },
      file,
      actorStaffUserId,
      firstAttachmentDescription,
    );
    return { payment, summary: summarizePayment(before.tagihan, before.paid + input.amount) };
  });
  return write.catch((error: unknown) => mapPaidFromWriteError(error));
}

// ---------- Reads for the detail page ----------

/** The purchase's payment history (listSupplierPayments: paid date order, voided rows kept). */
export async function listPurchasePayments(purchaseId: string, db: Database = defaultDb): Promise<SupplierPaymentRow[]> {
  return listSupplierPayments(eq(supplierPayments.purchaseId, purchaseId), db);
}
