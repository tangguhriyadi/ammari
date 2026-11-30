import { Card } from "@ammari/ui";
import { formatRupiah } from "@ammari/ui/lib";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { PaymentHistory, SummaryItem } from "@/components/supplier-payments/payment-history";
import { PaymentStatusBadge } from "@/components/supplier-payments/payment-status-badge";
import { RecordPaymentButton } from "@/components/supplier-payments/record-payment-button";
import type { RecordAttachmentView } from "@/lib/attachments/queries";
import { keepsOneAttachment } from "@/lib/attachments/rules";
import type { SupplierPaymentRow } from "@/lib/supplier-payments/payment-records";
import type { PaymentSummary } from "@/lib/supplier-payments/status";
import { addPurchaseNotaAction, findPurchaseNotaDuplicatesAction } from "../attachment-actions";
import { recordPurchasePaymentAction } from "../payment-actions";

// The purchase detail's "Pembayaran" and "Nota pemasok" sections (docs/plans/purchase-payments.md
// §9). Rendered only for finance.view_profit (the page decides; §7): every figure here is cost
// data. Recording, voiding and opening a payment's attachments additionally need
// supplier_payments.manage.

export function PurchasePaymentSection({
  purchaseId,
  purchaseNo,
  isCancelled,
  summary,
  payments,
  canRecord,
  closedMonths,
}: {
  purchaseId: string;
  purchaseNo: string;
  isCancelled: boolean;
  summary: PaymentSummary;
  payments: SupplierPaymentRow[];
  /** supplier_payments.manage (+ finance.view_profit, implied by this section rendering at all):
   * record, void, open proofs. */
  canRecord: boolean;
  closedMonths: ReadonlySet<string>;
}) {
  return (
    <section aria-labelledby="payments-heading" className="mt-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="payments-heading" className="text-lg font-semibold text-neutral-900">
          Pembayaran
        </h2>
        {canRecord && !isCancelled && (
          <RecordPaymentButton
            documentType="purchase"
            canPay={summary.remaining > 0}
            recordAction={recordPurchasePaymentAction}
            targetFields={{ purchaseId }}
            documentNo={purchaseNo}
            remaining={summary.remaining}
          />
        )}
      </div>

      <Card className="flex flex-col gap-3" data-testid="payment-summary">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-neutral-600">Status pembayaran</span>
          <PaymentStatusBadge status={summary.status} />
        </div>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <SummaryItem label="Tagihan" value={formatRupiah(summary.tagihan)} testId="payment-tagihan" />
          <SummaryItem label="Dibayar" value={formatRupiah(summary.paid)} testId="payment-paid" />
          {summary.overpaid > 0 ? (
            <SummaryItem label="Lebih bayar" value={formatRupiah(summary.overpaid)} testId="payment-overpaid" />
          ) : (
            <SummaryItem label="Sisa" value={formatRupiah(summary.remaining)} testId="payment-remaining" />
          )}
        </dl>
        {summary.overpaid > 0 && (
          <p className="text-sm text-warning-700">
            Lebih bayar {formatRupiah(summary.overpaid)}: yang sudah dibayar melebihi tagihan pesanan ini. Pengembalian dana dari pemasok belum dicatat di sini.
          </p>
        )}
        {isCancelled && summary.overpaid === 0 && <p className="text-sm text-neutral-600">Pesanan dibatalkan, tidak ada tagihan.</p>}
      </Card>

      <h3 className="mt-4 mb-2 text-base font-semibold text-neutral-900">Riwayat pembayaran</h3>
      <PaymentHistory documentType="purchase" payments={payments} canRecord={canRecord} closedMonths={closedMonths} />
    </section>
  );
}

/** "Nota pemasok" (P13; books-from-october.md §7.2, Q-15, session S9): 0-10 notas, each with a
 * description, in record_attachments. Never blocking anything, so the last one may be voided. */
export function PurchaseInvoiceSection({
  purchaseId,
  attachments,
  canManage,
}: {
  purchaseId: string;
  attachments: RecordAttachmentView[];
  /** inventory.manage (+ finance.view_profit): add, describe and void. Viewing needs inventory.view +
   * finance.view_profit, which rendering this section already implies. */
  canManage: boolean;
}) {
  return (
    <div className="mt-6">
      <AttachmentList
        title="Nota pemasok"
        emptyText="Belum ada nota. Nota tidak wajib."
        attachments={attachments}
        keepOne={keepsOneAttachment("purchase")}
        canManage={canManage}
        addTarget={{ purchaseId }}
        addAction={addPurchaseNotaAction}
        findDuplicates={findPurchaseNotaDuplicatesAction}
      />
    </div>
  );
}
