import Link from "next/link";
import { Badge, Card, EmptyState, TableContainer, TableHead, Th, Tr, Td, CardList } from "@ammari/ui";
import { formatDate, formatRupiah } from "@ammari/ui/lib";
import { AttachmentCountLink } from "@/components/attachments/attachment-count-link";
import { attachmentCountLabel } from "@/lib/attachments/form-rules";
import { PaidFromText } from "@/components/paid-from/paid-from-value";
import type { PurchaseListRow } from "@/lib/inventory/purchases";

const ITEM_TYPE_LABELS: Record<PurchaseListRow["itemType"], string> = { fabric: "Kain", accessory: "Aksesoris" };

function qtyLabel(row: PurchaseListRow): string {
  return row.itemType === "fabric" ? `${row.qty.toFixed(2)} yard` : `${row.qty} pcs`;
}

export function LegacyPurchaseList({
  rows,
  showPaidFrom,
  showAttachments,
}: {
  rows: PurchaseListRow[];
  /** Funding data: finance staff and whoever may change it. */
  showPaidFrom: boolean;
  /** finance.view_profit: who may open a legacy purchase's attachments. */
  showAttachments: boolean;
}) {
  if (rows.length === 0) {
    return <EmptyState title="Tidak ada pembelian lama" description="Pembelian yang dicatat sebelum ada pesanan pembelian akan muncul di sini." />;
  }

  // A legacy purchase records no payment method, so every one has a source to show. "Ubah" is on
  // its detail page (a phone card is one link).
  const paidFrom = (row: PurchaseListRow) => <PaidFromText record={{ paidFrom: row.paidFrom, setByStaff: row.paidFromSetByStaff, method: null }} />;

  return (
    <>
      <CardList>
        {rows.map((row) => (
          <li key={row.id} data-testid="legacy-card">
            <Link href={`/purchases/${row.id}`}>
              <Card className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-base text-neutral-900">
                    {row.itemName}
                    <span className="ml-2 text-sm text-neutral-600">{ITEM_TYPE_LABELS[row.itemType]}</span>
                    {row.voidedAt !== null && (
                      <span className="ml-2">
                        <Badge variant="neutral">Dibatalkan</Badge>
                      </span>
                    )}
                  </p>
                  <p className="text-sm text-neutral-600">
                    {formatDate(new Date(row.purchasedAt))}
                    {row.supplier ? ` · ${row.supplier}` : ""}
                    {" · "}
                    {qtyLabel(row)}
                  </p>
                  {showPaidFrom && (
                    <div className="flex items-baseline gap-1 text-sm text-neutral-800" data-testid="legacy-paid-from">
                      <span className="text-neutral-600">Dibayar dari:</span>
                      {paidFrom(row)}
                    </div>
                  )}
                  {/* Text, not a link: the whole card already opens the detail page. */}
                  {showAttachments && (
                    <p className="text-sm text-neutral-600" data-testid="attachment-count">
                      {attachmentCountLabel(row.attachmentCount)}
                    </p>
                  )}
                </div>
                {row.totalAmountPaid !== null && (
                  <span className="text-base font-semibold tabular-nums text-neutral-900">{formatRupiah(row.totalAmountPaid)}</span>
                )}
              </Card>
            </Link>
          </li>
        ))}
      </CardList>

      <TableContainer>
        <TableHead>
          <Th>Item</Th>
          <Th>Tanggal</Th>
          <Th>Supplier</Th>
          <Th>Jumlah</Th>
          <Th>Total harga</Th>
          {showPaidFrom && <Th>Dibayar dari</Th>}
          {showAttachments && <Th>Lampiran</Th>}
          <Th>Status</Th>
        </TableHead>
        <tbody>
          {rows.map((row) => (
            <Tr key={row.id} data-testid="legacy-row">
              <Td>
                <Link href={`/purchases/${row.id}`} className="font-medium text-brand hover:underline">
                  {row.itemName}
                </Link>
                <span className="ml-2 text-neutral-600">{ITEM_TYPE_LABELS[row.itemType]}</span>
              </Td>
              <Td className="text-neutral-700">{formatDate(new Date(row.purchasedAt))}</Td>
              <Td className="text-neutral-700">{row.supplier ?? "-"}</Td>
              <Td className="text-neutral-700 tabular-nums">{qtyLabel(row)}</Td>
              <Td className="text-neutral-700 tabular-nums">
                {row.totalAmountPaid !== null ? formatRupiah(row.totalAmountPaid) : "-"}
              </Td>
              {showPaidFrom && <Td className="text-neutral-700">{paidFrom(row)}</Td>}
              {showAttachments && (
                <Td>
                  <AttachmentCountLink count={row.attachmentCount} href={`/purchases/${row.id}`} recordLabel={`${row.itemName}, ${formatDate(new Date(row.purchasedAt))}`} />
                </Td>
              )}
              <Td>{row.voidedAt !== null ? <Badge variant="neutral">Dibatalkan</Badge> : null}</Td>
            </Tr>
          ))}
        </tbody>
      </TableContainer>
    </>
  );
}
