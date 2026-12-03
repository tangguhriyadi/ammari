import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { monthStartOf } from "@ammari/accounting";
import { Badge, Breadcrumb, Card, PageHeader } from "@ammari/ui";
import { formatDate, formatDateTime, formatRupiah } from "@ammari/ui/lib";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { PaidFromValue } from "@/components/paid-from/paid-from-value";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { lockedMonthLabel } from "@/lib/attachments/period";
import { listRecordAttachments } from "@/lib/attachments/queries";
import { ATTACHMENT_MANAGE_PERMISSIONS, keepsOneAttachment } from "@/lib/attachments/rules";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { listClosedMonths } from "@/lib/paid-from/closed-months";
import { PAYMENT_METHOD_LABELS } from "@/lib/supplier-payments/messages";
import { getSupplierPaymentDetail } from "@/lib/supplier-payments/payment-records";
import { addSupplierPaymentAttachmentAction, findDuplicateProofAction, voidSupplierPaymentAction } from "./actions";
import { voidedLine } from "./payment-history";
import { PAYMENT_DOCUMENT_BASE_PATHS, paymentDetailPath, type PaymentDocumentType } from "./payment-paths";
import { VoidRecordButton } from "./void-record-button";

// The detail view of one supplier payment, under "Pembelian" or "Produksi" by what it settles
// (books-from-october.md §7.2, session S9): the saved payment, "Dibayar dari", "Batalkan" and
// "Lampiran (n)". Gated by the keys that also manage its attachments.

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-neutral-600">{label}</dt>
      <dd className="text-base break-words text-neutral-900">{children}</dd>
    </div>
  );
}

export async function PaymentDetail({ id, documentType }: { id: string; documentType: PaymentDocumentType }) {
  await requireAllPermissions(ATTACHMENT_MANAGE_PERMISSIONS.supplier_payment);
  const detail = await getSupplierPaymentDetail(id);
  if (!detail) notFound();
  const { payment, document } = detail;
  // A batch payment opened under Pembelian (or the reverse) goes to its own menu.
  if (document.type !== documentType) redirect(paymentDetailPath(document.type, payment.id));

  const [closedMonths, attachments] = await Promise.all([listClosedMonths(), listRecordAttachments({ type: "supplier_payment", id: payment.id })]);
  const basePath = PAYMENT_DOCUMENT_BASE_PATHS[document.type];
  const documentHref = `${basePath}/${document.id}`;
  const voided = payment.voidedAt !== null;

  return (
    <>
      <Breadcrumb items={[...rootCrumbs(basePath), { label: document.documentNo, href: documentHref }, { label: payment.paymentNo }]} />
      <PageHeader title={payment.paymentNo} description={`Pembayaran untuk ${document.documentNo}`} />
      <div className="flex max-w-3xl flex-col gap-6">
        <Card className="flex flex-col gap-3">
          {voided && (
            <div className="flex flex-col items-start gap-1">
              <Badge variant="neutral">Dibatalkan</Badge>
              <p className="text-sm text-neutral-700">{voidedLine(payment)}</p>
            </div>
          )}
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Row label="Jumlah">
              <span className="font-semibold tabular-nums">{formatRupiah(payment.amount)}</span>
            </Row>
            <Row label="Tanggal bayar">{formatDate(new Date(payment.paidAt))}</Row>
            <Row label="Metode">{PAYMENT_METHOD_LABELS[payment.method]}</Row>
            <Row label="Dibayar dari">
              <PaidFromValue
                record={{
                  paidFrom: payment.paidFrom,
                  setByStaff: payment.paidFromSetByStaff,
                  date: payment.paidAt,
                  method: payment.method,
                  voided,
                  monthClosed: closedMonths.has(monthStartOf(payment.paidAt)),
                }}
                target={{ kind: "payment", id: payment.id }}
                documentLabel={payment.paymentNo}
                canChange
              />
            </Row>
            <Row label="Dibayar kepada">{payment.supplierName ?? "Tanpa pemasok"}</Row>
            <Row label="Untuk">
              <Link href={documentHref} className="font-medium text-brand hover:underline">
                {document.documentNo}
              </Link>
            </Row>
            {payment.note && <Row label="Catatan">{payment.note}</Row>}
            <Row label="Dicatat">
              {formatDateTime(payment.createdAt)}
              {payment.recordedByName ? ` oleh ${payment.recordedByName}` : ""}
            </Row>
          </dl>
          {!voided && (
            <div>
              <VoidRecordButton kind="payment" id={payment.id} label={payment.paymentNo} voidAction={voidSupplierPaymentAction} />
            </div>
          )}
        </Card>
        <AttachmentList
          attachments={attachments}
          keepOne={keepsOneAttachment("supplier_payment")}
          addTarget={{ paymentId: payment.id }}
          addAction={addSupplierPaymentAttachmentAction}
          lockedMonth={lockedMonthLabel(payment.paidAt, closedMonths)}
          findDuplicates={findDuplicateProofAction}
        />
      </div>
    </>
  );
}
