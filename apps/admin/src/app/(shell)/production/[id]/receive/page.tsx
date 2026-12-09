import { notFound, redirect } from "next/navigation";
import { PageHeader, Breadcrumb } from "@ammari/ui";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { isUuid } from "@/lib/purchases/queries";
import { getBatchDetail } from "@/lib/production/queries";
import { getBatchReceiptSummary } from "@/lib/receipts/production";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { BatchReceiveForm } from "../../_components/batch-receive-form";

/** "Terima hasil" (inventory.receive, D10) for a posted batch's output — its own page, like the
 * purchase receipt: the person using it is standing next to the finished goods with a phone.
 * Quantities only, never cost. */
export default async function ReceiveBatchOutputPage({ params }: { params: Promise<{ id: string }> }) {
  // production.manage too: after saving (and on "Batal") the receiver lands on the batch detail
  // page, which needs it — a receive-only role would otherwise be sent to a 403.
  const session = await requireAllPermissions(["inventory.receive", "production.manage"]);
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const batch = await getBatchDetail(id);
  if (!batch) notFound();
  if (batch.status !== "posted") redirect(`/production/${id}`);
  const summary = await getBatchReceiptSummary(id);
  if (!summary) notFound();
  // The summary's effective status, not the stored one — see BatchReceiptSummary.receiptStatus.
  if (!summary.acceptsReceipts) redirect(`/production/${id}`);
  // D30: a batch costed on delivered pcs takes any quantity on any line until it is closed.
  const noCap = summary.costingMethod === "delivered";
  // 'planned' batches: open but nothing left to receive means every line is settled (S5).
  const openLines = noCap ? summary.lines : summary.lines.filter((line) => line.outstanding > 0);
  if (openLines.length === 0) redirect(`/production/${id}`);

  const batchLines = new Map(batch.lines.map((line) => [line.id, line]));

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/production"), { label: batch.batchNo, href: `/production/${id}` }, { label: "Terima hasil" }]} />
      <PageHeader title="Terima hasil produksi" description={`${batch.batchNo} · ${batch.fabricName}`} />
      <BatchReceiveForm
        batchId={id}
        receiverName={session.staffUser.name}
        noCap={noCap}
        lines={openLines.map((line) => {
          // The receipt summary has no product or colour hex; the batch's own lines do.
          const batchLine = batchLines.get(line.id);
          return {
            id: line.id,
            productId: batchLine?.productId ?? line.productName,
            productName: line.productName,
            colorName: line.colorName,
            colorHex: batchLine?.colorHex ?? null,
            size: line.size,
            planned: line.planned,
            received: line.received,
            outstanding: line.outstanding,
            delivered: line.delivered,
          };
        })}
      />
    </>
  );
}
