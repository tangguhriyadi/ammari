import type { ReactNode } from "react";
import { Badge, Card, CardList, TableContainer, TableHead, Td, Th, Tr } from "@ammari/ui";
import { formatDate, formatDateTime, formatRupiah } from "@ammari/ui/lib";
import { monthStartOf } from "@ammari/accounting";
import { AttachmentCountLink } from "@/components/attachments/attachment-count-link";
import { PaidFromValue } from "@/components/paid-from/paid-from-value";
import { attachmentCountLabel } from "@/lib/attachments/form-rules";
import { PAYMENT_METHOD_LABELS } from "@/lib/supplier-payments/messages";
import type { SupplierPaymentRow } from "@/lib/supplier-payments/payment-records";
import { voidSupplierPaymentAction } from "./actions";
import { paymentDetailPath, type PaymentDocumentType } from "./payment-paths";
import { VoidRecordButton } from "./void-record-button";

// The "Riwayat pembayaran" list of a purchase or a batch (docs/plans/purchase-payments.md §9):
// a card per payment on phones, a table on tablet/desktop. Voided rows stay, struck through with
// "Dibatalkan" and the reason, and no longer count (P6). Rendered only for finance.view_profit
// (every figure is cost data). Each row shows its attachment count, which opens the payment's page
// (books-from-october.md §7.2); that page and voiding additionally need supplier_payments.manage
// (`canRecord`).

export function voidedLine(row: { voidedAt: Date | null; voidedByName: string | null; voidReason: string | null }): string | null {
  if (!row.voidedAt) return null;
  return `Dibatalkan ${formatDateTime(row.voidedAt)}${row.voidedByName ? ` oleh ${row.voidedByName}` : ""}: ${row.voidReason ?? ""}`;
}

export function Struck({ voided, children }: { voided: boolean; children: ReactNode }) {
  return voided ? <span className="text-neutral-500 line-through">{children}</span> : <>{children}</>;
}

export function SummaryItem({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div>
      <dt className="text-sm text-neutral-600">{label}</dt>
      <dd className="text-base font-semibold tabular-nums text-neutral-900" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

export function PaymentHistory({
  documentType,
  payments,
  canRecord,
  closedMonths,
}: {
  /** Which menu the payments' pages live under. */
  documentType: PaymentDocumentType;
  payments: SupplierPaymentRow[];
  canRecord: boolean;
  /** First days of the closed months: "Dibayar dari" cannot change in them. */
  closedMonths: ReadonlySet<string>;
}) {
  if (payments.length === 0) return <p className="text-base text-neutral-600">Belum ada pembayaran.</p>;

  const attachmentCell = (payment: SupplierPaymentRow) =>
    canRecord ? (
      <AttachmentCountLink count={payment.attachmentCount} href={paymentDetailPath(documentType, payment.id)} recordLabel={payment.paymentNo} />
    ) : (
      <span className="text-sm text-neutral-600" data-testid="attachment-count">
        {attachmentCountLabel(payment.attachmentCount)}
      </span>
    );
  const voidButton = (payment: SupplierPaymentRow) =>
    canRecord && payment.voidedAt === null ? (
      <VoidRecordButton kind="payment" id={payment.id} label={payment.paymentNo} voidAction={voidSupplierPaymentAction} />
    ) : null;
  // Changing it needs the same key as recording the payment (books-from-october.md §8).
  const paidFromCell = (payment: SupplierPaymentRow, showLabel: boolean) => (
    <PaidFromValue
      record={{
        paidFrom: payment.paidFrom,
        setByStaff: payment.paidFromSetByStaff,
        date: payment.paidAt,
        method: payment.method,
        voided: payment.voidedAt !== null,
        monthClosed: closedMonths.has(monthStartOf(payment.paidAt)),
      }}
      target={{ kind: "payment", id: payment.id }}
      documentLabel={payment.paymentNo}
      canChange={canRecord}
      showLabel={showLabel}
    />
  );
  const payeeName = (payment: SupplierPaymentRow) => payment.supplierName ?? "Tanpa pemasok";

  return (
    <>
      <CardList>
        {payments.map((payment) => {
          const voided = payment.voidedAt !== null;
          return (
            <li key={payment.id} data-testid="payment-card">
              <Card className="flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-base font-medium text-neutral-900">
                      <Struck voided={voided}>{payment.paymentNo}</Struck>
                    </p>
                    <p className="text-sm text-neutral-600">
                      {formatDate(new Date(payment.paidAt))} · {PAYMENT_METHOD_LABELS[payment.method]}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-base font-semibold tabular-nums text-neutral-900">
                      <Struck voided={voided}>{formatRupiah(payment.amount)}</Struck>
                    </span>
                    {voided && <Badge variant="neutral">Dibatalkan</Badge>}
                  </div>
                </div>
                <p className="text-sm text-neutral-600">
                  Kepada {payeeName(payment)} · dicatat {formatDateTime(payment.createdAt)}
                  {payment.recordedByName ? ` oleh ${payment.recordedByName}` : ""}
                </p>
                {paidFromCell(payment, true)}
                {payment.note && <p className="text-sm text-neutral-800">{payment.note}</p>}
                {voided && <p className="text-sm text-neutral-700">{voidedLine(payment)}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {attachmentCell(payment)}
                  {voidButton(payment)}
                </div>
              </Card>
            </li>
          );
        })}
      </CardList>
      <TableContainer>
        <TableHead>
          <Th>No. bayar</Th>
          <Th>Tanggal</Th>
          <Th>Metode</Th>
          <Th>Dibayar dari</Th>
          <Th>Jumlah</Th>
          <Th>Dibayar kepada</Th>
          <Th>Dicatat oleh</Th>
          <Th>Lampiran</Th>
          <Th>Catatan</Th>
          {canRecord && <Th>Aksi</Th>}
        </TableHead>
        <tbody>
          {payments.map((payment) => {
            const voided = payment.voidedAt !== null;
            return (
              <Tr key={payment.id} data-testid="payment-row">
                <Td className="font-medium text-neutral-900">
                  <div className="flex flex-col items-start gap-1">
                    <Struck voided={voided}>{payment.paymentNo}</Struck>
                    {voided && <Badge variant="neutral">Dibatalkan</Badge>}
                  </div>
                </Td>
                <Td className="text-neutral-700">{formatDate(new Date(payment.paidAt))}</Td>
                <Td className="text-neutral-700">{PAYMENT_METHOD_LABELS[payment.method]}</Td>
                <Td>{paidFromCell(payment, false)}</Td>
                <Td className="tabular-nums text-neutral-900">
                  <Struck voided={voided}>{formatRupiah(payment.amount)}</Struck>
                </Td>
                <Td className="text-neutral-700">{payeeName(payment)}</Td>
                <Td className="text-neutral-700">
                  {payment.recordedByName ?? "-"}
                  <span className="block text-sm text-neutral-600">{formatDateTime(payment.createdAt)}</span>
                </Td>
                <Td>{attachmentCell(payment)}</Td>
                <Td className="max-w-64 text-neutral-700">
                  {payment.note ?? (voided ? null : "-")}
                  {voided && <span className="block text-sm text-neutral-700">{voidedLine(payment)}</span>}
                </Td>
                {canRecord && <Td>{voidButton(payment)}</Td>}
              </Tr>
            );
          })}
        </tbody>
      </TableContainer>
    </>
  );
}
