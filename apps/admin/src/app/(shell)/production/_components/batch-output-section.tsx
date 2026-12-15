import type { ReactNode } from "react";
import Link from "next/link";
import { Badge, Button, Card } from "@ammari/ui";
import { formatDate, formatDateTime, formatRupiah } from "@ammari/ui/lib";
import type { DocumentDefectMovementRow } from "@/lib/defects/queries";
import { isOpenBatchReceiptStatus } from "@/lib/production/receipt-status";
import type { BatchReceiptLine, BatchReceiptRow, BatchReceiptSummary } from "@/lib/receipts/production";
import type { LineDefectTotals } from "@/lib/defects/valuation";
import { DefectHistory } from "../../purchases/_components/defect-history";
import { DisposeDefectsButton, ReturnDefectsButton } from "../../purchases/_components/defect-actions";
import { ReverseReceiptButton } from "../../purchases/_components/reverse-receipt-button";
import { CloseBatchButton, ReopenBatchButton, type CloseBatchPreview } from "./close-batch-button";
import { planDifferenceLabel } from "@/lib/production/plan-difference";
import { groupLinesByProduct, sizeLabel } from "@/lib/production/group-lines";
import { ColourName } from "@/components/production/colour-grid";
import { ProductPanel } from "@/components/production/product-panel";
import { ReceiptStatusBadge } from "./receipt-status-badge";

function variantLabel(line: Pick<BatchReceiptLine, "productName" | "colorName" | "size">): string {
  return `${line.productName} · ${line.colorName} · ${sizeLabel(line.size)}`;
}

/** "Hasil produksi" (docs/plans/suppliers-goods-receipt.md §7, S4 + S5 + S6): a posted batch's
 * output, per variant planned / received / defective (still held) / returned / released /
 * outstanding, its receipts, its defect history, and the receive / close / reverse actions plus,
 * for inventory.manage, the defect dispositions per line. Quantities for every session that can
 * open the batch; the defect VALUE only when the caller passes it (finance.view_profit). */
export function BatchOutputSection({
  batchId,
  summary,
  batchLines,
  receipts,
  defectRows,
  defectValue,
  canReceive,
  canManage,
  lineTotals,
  closePreview = null,
}: {
  batchId: string;
  /** D30: the close dialog's adjustment preview; only for finance.view_profit. */
  closePreview?: CloseBatchPreview | null;
  summary: BatchReceiptSummary;
  /** The batch's own lines: the receipt summary has no product id or colour hex. */
  batchLines: readonly { id: string; productId: string; colorHex: string | null }[];
  receipts: BatchReceiptRow[];
  /** Already stripped of cost for a session without finance.view_profit. */
  defectRows: DocumentDefectMovementRow[];
  /** Value still held in defect stock from this batch; null when not shown. */
  defectValue: number | null;
  canReceive: boolean;
  canManage: boolean;
  /** Each holding line's own defect totals, by batch line id (disposal preview, §10 R1); empty
   * without finance.view_profit. */
  lineTotals: ReadonlyMap<string, LineDefectTotals>;
}) {
  // D30: a batch costed on delivered pcs takes receipts (any quantity) until "Tutup batch".
  const deliveredCosting = summary.costingMethod === "delivered";
  const isOpen = deliveredCosting ? summary.acceptsReceipts : isOpenBatchReceiptStatus(summary.receiptStatus);
  // Open but fully settled (some of it as defects): nothing left to receive, only to close.
  const hasOutstanding = deliveredCosting || summary.lines.some((line) => line.outstanding > 0);
  const outstandingPcs = summary.lines.reduce((sum, line) => sum + Math.max(0, line.outstanding), 0);

  return (
    <section aria-labelledby="batch-output-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="batch-output-heading" className="text-lg font-semibold text-neutral-900">
          Hasil produksi
        </h2>
        <div className="flex flex-wrap justify-end gap-2">
          {summary.reopenedAt && <Badge variant="neutral">Dibuka kembali</Badge>}
          <ReceiptStatusBadge status={summary.receiptStatus} />
        </div>
      </div>

      {isOpen && (
        <p className="text-base text-neutral-700">
          Stok barang jadi bertambah saat hasil produksi diterima, bukan saat posting. Terima hasil yang sudah selesai dan siap dijual.
        </p>
      )}

      {summary.closedAt && (
        <div className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-4">
          <Row label="Ditutup" value={`${formatDateTime(summary.closedAt)}${summary.closedByName ? ` · ${summary.closedByName}` : ""}`} />
          {summary.closeReason && <Row label="Alasan" value={summary.closeReason} />}
          {summary.reopenedAt && (
            <>
              <Row label="Dibuka kembali" value={`${formatDateTime(summary.reopenedAt)}${summary.reopenedByName ? ` · ${summary.reopenedByName}` : ""}`} />
              {summary.reopenReason && <Row label="Alasan dibuka" value={summary.reopenReason} />}
            </>
          )}
        </div>
      )}

      {isOpen && deliveredCosting && (
        <p className="text-base text-neutral-700" data-testid="delivered-costing-note">
          Penjahit boleh menyetor lebih atau kurang dari rencana. Tutup batch setelah semua hasil datang: HPP akhir dihitung dari jumlah yang datang.
        </p>
      )}

      {isOpen && !hasOutstanding && (
        <p className="text-base text-neutral-700">Semua sisa sudah diterima atau dicatat cacat. Barang cacat bisa dikembalikan ke penjahit untuk diperbaiki atau dilepas. Tutup batch jika tidak ada lagi yang ditunggu.</p>
      )}

      {isOpen && (canReceive || canManage) && (
        <div className="flex flex-wrap gap-2">
          {canReceive && hasOutstanding && (
            <Link href={`/production/${batchId}/receive`}>
              <Button>Terima hasil</Button>
            </Link>
          )}
          {canManage && <CloseBatchButton batchId={batchId} outstandingPcs={outstandingPcs} deliveredCosting={deliveredCosting} preview={closePreview} />}
        </div>
      )}

      {deliveredCosting && summary.receiptStatus === "closed" && canManage && (
        <div className="flex flex-wrap gap-2">
          <ReopenBatchButton batchId={batchId} />
        </div>
      )}

      <OutputLines
        lines={summary.lines}
        batchLines={batchLines}
        deliveredCosting={deliveredCosting}
        actions={
          canManage
            ? (line) =>
                line.defectHeld > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    <ReturnDefectsButton
                      sourceType="production_batch"
                      lineId={line.id}
                      itemLabel={variantLabel(line)}
                      maxQty={line.defectHeld}
                      isFabric={false}
                      documentClosed={summary.receiptStatus === "closed"}
                    />
                    <DisposeDefectsButton
                      sourceType="production_batch"
                      lineId={line.id}
                      itemLabel={variantLabel(line)}
                      maxQty={line.defectHeld}
                      isFabric={false}
                      lineTotals={lineTotals.get(line.id) ?? null}
                    />
                  </div>
                ) : null
            : undefined
        }
      />

      <h3 className="mt-2 text-base font-semibold text-neutral-900">Riwayat penerimaan</h3>
      <ReceiptHistory receipts={receipts} canReverse={canManage} />

      <h3 className="mt-2 text-base font-semibold text-neutral-900">Barang cacat</h3>
      {defectValue !== null && (
        <div className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-4">
          <Row label="Nilai cacat" value={formatRupiah(defectValue)} />
        </div>
      )}
      <DefectHistory rows={defectRows} emptyText="Tidak ada barang cacat dari batch ini." canReverse={canManage} />
    </section>
  );
}

/** Rencana / Diterima / Cacat / Ditukar / Dilepas / Sisa per size, under each colour of each product.
 * "Cacat" is what is STILL held in defect stock (it shrinks after a return or a release).
 * D30: a batch costed on delivered pcs shows "Datang" (good + defect − returned) and how it compares
 * with the plan as information, instead of "Sisa". One responsive layout (a panel per product, a
 * small sizes-by-figures table per colour); it scrolls sideways inside the colour block if there
 * are more sizes than fit. */
function OutputLines({
  lines,
  batchLines,
  actions,
  deliveredCosting = false,
}: {
  lines: BatchReceiptLine[];
  batchLines: readonly { id: string; productId: string; colorHex: string | null }[];
  actions?: (line: BatchReceiptLine) => ReactNode;
  deliveredCosting?: boolean;
}) {
  const meta = new Map(batchLines.map((line) => [line.id, line]));
  const groups = groupLinesByProduct(
    lines.map((line) => ({ ...line, productId: meta.get(line.id)?.productId ?? line.productName, colorHex: meta.get(line.id)?.colorHex ?? null })),
  );
  const hasDefects = lines.some((line) => line.rejected !== 0);
  const metrics: { label: string; value: (line: BatchReceiptLine) => number }[] = [
    { label: "Rencana", value: (line) => line.planned },
    { label: "Diterima", value: (line) => line.received },
    { label: "Cacat", value: (line) => line.defectHeld },
    { label: "Ditukar", value: (line) => line.returned },
    { label: "Dilepas", value: (line) => line.released },
    // D31: defect pcs sold through manual orders (order numbers in the defect history below).
    ...(lines.some((line) => line.defectSold !== 0) ? [{ label: "Terjual cacat", value: (line: BatchReceiptLine) => line.defectSold }] : []),
    deliveredCosting ? { label: "Datang", value: (line) => line.delivered } : { label: "Sisa", value: (line) => line.outstanding },
  ];
  return (
    <>
      <div className="flex flex-col gap-2" data-testid="output-products">
        {groups.map((group) => {
          const total = (pick: (line: BatchReceiptLine) => number) => group.lines.reduce((sum, line) => sum + pick(line), 0);
          return (
            <ProductPanel
              key={group.productId}
              panelKey={group.productId}
              testId="output-product"
              title={group.productName}
              defaultOpen={groups.length === 1}
              summary={`Rencana ${total((l) => l.planned)} · Diterima ${total((l) => l.received)} · Cacat ${total((l) => l.defectHeld)} · ${
                deliveredCosting ? `Datang ${total((l) => l.delivered)}` : `Sisa ${total((l) => l.outstanding)}`
              } pcs`}
            >
              <div className="flex flex-col gap-4">
                {group.colours.map((colour) => {
                  const cells = colour.cells.filter((cell): cell is NonNullable<typeof cell> => cell !== undefined);
                  const withActions = actions ? cells.filter((cell) => cell.defectHeld > 0) : [];
                  const differing = deliveredCosting ? cells.filter((cell) => planDifferenceLabel(cell.planned, cell.delivered) !== null) : [];
                  return (
                    <div key={colour.key} data-testid="output-colour" className="flex flex-col gap-2">
                      <ColourName name={colour.colorName} hex={colour.colorHex} />
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-max border-collapse text-sm">
                          <thead>
                            <tr>
                              <th scope="col" className="w-0 pr-3 text-left font-normal text-neutral-600">
                                <span className="sr-only">Ukuran</span>
                              </th>
                              {colour.cells.map((cell, index) => (
                                <th key={group.sizes[index]} scope="col" className="min-w-16 px-1 py-1 text-right align-bottom font-semibold text-neutral-900">
                                  {sizeLabel(group.sizes[index]!)}
                                  {cell && <span className="block break-all font-mono text-[11px] font-normal leading-tight text-neutral-600">{cell.sku}</span>}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {metrics.map((metric) => (
                              <tr key={metric.label} className="border-t border-neutral-200">
                                <th scope="row" className="whitespace-nowrap py-1 pr-3 text-left font-normal text-neutral-600">
                                  {metric.label}
                                </th>
                                {colour.cells.map((cell, index) => (
                                  <td
                                    key={group.sizes[index]}
                                    data-testid={cell ? "output-cell" : undefined}
                                    data-metric={cell ? metric.label : undefined}
                                    data-size={cell ? cell.size : undefined}
                                    className="px-1 py-1 text-right tabular-nums text-neutral-900"
                                  >
                                    {cell ? metric.value(cell) : <span className="text-neutral-500">–</span>}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {differing.map((cell) => (
                        <p key={cell.id} data-testid="output-plan-info" className="text-sm text-neutral-600">
                          {sizeLabel(cell.size)}: {planDifferenceLabel(cell.planned, cell.delivered)}
                        </p>
                      ))}
                      {withActions.map((cell) => (
                        <div key={cell.id} data-testid="output-defect-actions" className="flex flex-wrap items-center gap-2">
                          <span className="text-sm text-neutral-600">{sizeLabel(cell.size)}</span>
                          {actions?.(cell)}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </ProductPanel>
          );
        })}
      </div>
      <p className="text-sm text-neutral-600">Jumlah dalam pcs.</p>
      {hasDefects && (
        <p className="text-sm text-neutral-600">
          Cacat: stok cacat yang masih disimpan. Ditukar: dikembalikan ke penjahit untuk diperbaiki atau diganti. Dilepas: dihibahkan atau dibuang (dulu juga dilelang). Terjual cacat: dijual apa adanya lewat pesanan manual.
        </p>
      )}
    </>
  );
}

function ReceiptHistory({ receipts, canReverse }: { receipts: BatchReceiptRow[]; canReverse: boolean }) {
  if (receipts.length === 0) return <p className="text-base text-neutral-600">Belum ada hasil yang diterima.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {receipts.map((receipt) => (
        <li key={receipt.id} data-testid="receipt-row">
          <Card className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-base font-medium text-neutral-900">
                {receipt.receiptNo}
                {receipt.kind === "reversal" && <span className="ml-2 text-sm font-normal text-neutral-600">Pembatalan {receipt.reversesReceiptNo}</span>}
              </p>
              {receipt.reversedAt !== null && <Badge variant="neutral">Dibatalkan</Badge>}
            </div>
            <p className="text-sm text-neutral-600">
              Diterima {formatDate(new Date(receipt.receivedAt))}
              {receipt.receivedByName ? ` oleh ${receipt.receivedByName}` : ""}
              {" · "}dicatat {formatDateTime(receipt.createdAt)}
              {receipt.createdByName ? ` oleh ${receipt.createdByName}` : ""}
            </p>
            <ul className="text-sm text-neutral-800">
              {receipt.items.map((item) => (
                <li key={item.productionBatchItemId}>
                  {item.label}: {item.qtyAccepted} pcs
                  {item.qtyRejected !== 0 && <> · ditolak (cacat) {item.qtyRejected} pcs</>}
                </li>
              ))}
            </ul>
            {receipt.note && receipt.kind === "receipt" && <p className="text-sm text-neutral-600">{receipt.note}</p>}
            {canReverse && receipt.kind === "receipt" && receipt.reversedAt === null && (
              <div>
                <ReverseReceiptButton
                  receiptId={receipt.id}
                  receiptNo={receipt.receiptNo}
                  description="Stok barang jadi yang masuk dari penerimaan ini akan dibalik. Hanya bisa dilakukan jika SKU-nya belum terjual atau disesuaikan sesudahnya."
                />
              </div>
            )}
          </Card>
        </li>
      ))}
    </ul>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-neutral-600">{label}</span>
      <span className="text-right text-base text-neutral-900">{value}</span>
    </div>
  );
}
