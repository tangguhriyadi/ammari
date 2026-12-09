import { notFound } from "next/navigation";
import { isUuid } from "@/lib/purchases/queries";
import { PageHeader, Breadcrumb } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { getBatchDetail, getBatchExtraCosts, listEligibleSkusForFabric } from "@/lib/production/queries";
import { getBatchReceiptSummary, listReceiptsForBatch } from "@/lib/receipts/production";
import { getLineDefectTotals, heldDefectValue, listDefectMovementsForBatch, stripDefectMovementAmounts } from "@/lib/defects/queries";
import type { LineDefectTotals } from "@/lib/defects/valuation";
import { listActiveCostComponents } from "@/lib/production/cost-components";
import { listFabricColorBalances } from "@/lib/inventory/fabric-stock";
import { toFabricUsageStock } from "@/lib/production/fabric-usage-stock";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { listActiveSupplierOptions } from "@/lib/suppliers/queries";
import { ProductionBatchForm } from "../_components/production-batch-form";
import { ProductionBatchReadOnly } from "../_components/production-batch-readonly";
import { BatchStatusBadge } from "../_components/production-batch-list";
import { BatchOutputSection } from "../_components/batch-output-section";
import { BatchCostsSection } from "../_components/batch-costs-section";
import { AccessoryNeedsSection } from "../_components/accessory-needs-section";
import { DraftControls } from "../_components/draft-controls";
import { BatchPaymentSection, DraftPaymentNotice } from "../_components/batch-payment-section";
import { PaymentStatusBadge } from "@/components/supplier-payments/payment-status-badge";
import { listClosedMonths } from "@/lib/paid-from/closed-months";
import { getBatchPaymentSummary, listBatchPayments } from "@/lib/supplier-payments/batch-payments";
import { getClosePreview } from "@/lib/production/closing";
import type { CloseBatchPreview } from "../_components/close-batch-button";

export default async function ProductionBatchDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("production.manage");
  const { id } = await params;
  // A malformed id would otherwise reach Postgres as a uuid cast error (a 500), not a 404.
  if (!isUuid(id)) notFound();
  const batch = await getBatchDetail(id);
  if (!batch) notFound();

  const canViewProfit = session.permissionKeys.includes("finance.view_profit");

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/production"), { label: batch.batchNo }]} />
      <div className="flex items-center justify-between gap-2">
        <PageHeader title={batch.batchNo} />
        <BatchStatusBadge status={batch.status} />
      </div>

      {batch.status === "posted" ? (
        <PostedView batch={batch} canViewProfit={canViewProfit} permissionKeys={session.permissionKeys} />
      ) : (
        <DraftView batch={batch} canViewProfit={canViewProfit} />
      )}
    </>
  );
}

async function PostedView({
  batch,
  canViewProfit,
  permissionKeys,
}: {
  batch: NonNullable<Awaited<ReturnType<typeof getBatchDetail>>>;
  canViewProfit: boolean;
  permissionKeys: readonly string[];
}) {
  // Supplier payments (docs/plans/purchase-payments.md §7, S4): the status badge for every viewer
  // (A8); amounts and history only for finance.view_profit, queried only then.
  const canRecordPayments = canViewProfit && permissionKeys.includes("supplier_payments.manage");
  const [summary, receipts, defectRowsRaw, paymentSummary, payments, closedMonths] = await Promise.all([
    getBatchReceiptSummary(batch.id),
    listReceiptsForBatch(batch.id),
    listDefectMovementsForBatch(batch.id),
    getBatchPaymentSummary(batch.id),
    canViewProfit ? listBatchPayments(batch.id) : Promise.resolve([]),
    listClosedMonths(),
  ]);
  if (!summary || !paymentSummary) notFound();
  const defectRows = stripDefectMovementAmounts(defectRowsRaw, canViewProfit);
  const canManage = permissionKeys.includes("inventory.manage");
  // Cost data (the disposal dialog's live value preview): only for finance.view_profit.
  const heldLineIds = canManage && canViewProfit ? summary.lines.filter((line) => line.defectHeld > 0).map((line) => line.id) : [];
  const lineTotals = new Map<string, LineDefectTotals>(
    await Promise.all(heldLineIds.map(async (id) => [id, await getLineDefectTotals({ productionBatchItemId: id })] as const)),
  );
  // D30: the close dialog's adjustment preview, cost data, so only for finance.view_profit (and
  // only queried when the close button can show).
  const closePreview: CloseBatchPreview | null =
    canManage && canViewProfit && summary.costingMethod === "delivered" && summary.acceptsReceipts ? toClosePreview(await getClosePreview(batch.id), batch.lines) : null;

  return (
    <>
      <p className="mb-4 flex items-center gap-2 text-sm text-neutral-600">
        Pembayaran <PaymentStatusBadge status={paymentSummary.overall.status} />
      </p>
      <ProductionBatchReadOnly batch={batch} />
      <div className="mt-6">
        <BatchOutputSection
          batchId={batch.id}
          summary={summary}
          batchLines={batch.lines}
          receipts={receipts}
          defectRows={defectRows}
          defectValue={defectRows.length > 0 ? heldDefectValue(defectRows) : null}
          // Receiving needs inventory.receive (D10); the receive page also needs production.manage,
          // which this page already required.
          canReceive={permissionKeys.includes("inventory.receive")}
          canManage={canManage}
          lineTotals={lineTotals}
          closePreview={closePreview}
        />
      </div>
      {canViewProfit && (
        <div className="mt-6">
          <BatchCostsSection batchId={batch.id} fabricYards={batch.fabricYards} lines={batch.lines} receiptSummary={summary} defectRows={defectRowsRaw} />
        </div>
      )}
      {canViewProfit && (
        <BatchPaymentSection batchId={batch.id} batchNo={batch.batchNo} summary={paymentSummary} payments={payments} canRecord={canRecordPayments} closedMonths={closedMonths} />
      )}
    </>
  );
}

async function DraftView({
  batch,
  canViewProfit,
}: {
  batch: NonNullable<Awaited<ReturnType<typeof getBatchDetail>>>;
  canViewProfit: boolean;
}) {
  // Cost data is never fetched at all for a session without finance.view_profit: same
  // ProductBatasHpp pattern used by products/[id]/page.tsx. Independent reads, so in parallel.
  const [eligibleSkus, extraCosts, activeCostComponents, supplierOptions, fabricColorBalances] = await Promise.all([
    listEligibleSkusForFabric(batch.fabricId),
    canViewProfit ? getBatchExtraCosts(batch.id) : Promise.resolve([]),
    canViewProfit ? listActiveCostComponents() : Promise.resolve([]),
    canViewProfit ? listActiveSupplierOptions("service") : Promise.resolve([]),
    // Quantities for every production.manage session (shown next to each usage row); values
    // stripped below without finance.view_profit.
    listFabricColorBalances(batch.fabricId),
  ]);

  return (
    <>
      <ProductionBatchForm
        mode="edit"
        batchId={batch.id}
        fixedFabricName={batch.fabricName}
        // Values never shipped to a session without finance.view_profit (toFabricUsageStock).
        fixedFabricStock={toFabricUsageStock(fabricColorBalances, canViewProfit)}
        initialValues={{
          fabricId: batch.fabricId,
          producedAt: batch.producedAt,
          fabricYards: batch.fabricYards,
          notes: batch.notes ?? "",
          lines: batch.lines.map((line) => ({ sku: line.sku, qty: line.qty })),
          fabricUsages: batch.fabricUsages,
        }}
        eligibleSkus={eligibleSkus}
        canViewProfit={canViewProfit}
        initialExtraCosts={
          canViewProfit
            ? extraCosts.map((line) => ({
                id: line.id,
                clientKey: line.id, // already stable (a real server row) — no need to mint a new one
                costComponentId: line.costComponentId,
                componentName: line.componentName,
                costType: line.costType,
                unitPrice: String(line.unitPrice),
                supplierId: line.supplierId ?? "",
                currentSupplier:
                  line.supplierId !== null && line.supplierName !== null
                    ? { id: line.supplierId, name: line.supplierName, isActive: line.supplierIsActive ?? false }
                    : null,
                productId: line.productId ?? "",
                productName: line.productName ?? undefined,
              }))
            : undefined
        }
        activeCostComponents={activeCostComponents}
        supplierOptions={supplierOptions}
      />
      <div className="mt-6">
        <AccessoryNeedsSection batchId={batch.id} />
      </div>
      <div className="mt-6">
        <DraftControls batchId={batch.id} canPost={canViewProfit} />
      </div>
      {canViewProfit && <DraftPaymentNotice />}
    </>
  );
}

function toClosePreview(
  preview: Awaited<ReturnType<typeof getClosePreview>>,
  lines: readonly { id: string; productId: string; productName: string; unitCostAmount: number }[],
): CloseBatchPreview | null {
  if (!preview) return null;
  const products = new Map<string, CloseBatchPreview["products"][number]>();
  for (const line of lines) {
    const final = preview.finalByProduct.get(line.productId);
    if (final === undefined || products.has(line.productId)) continue;
    products.set(line.productId, { name: line.productName, provisionalUnitCost: line.unitCostAmount, finalUnitCost: final });
  }
  const previewLines = preview.lines;
  const sum = (pick: (line: (typeof previewLines)[number]) => number) => previewLines.reduce((total, line) => total + pick(line), 0);
  return {
    deliveredPcs: preview.deliveredPcs,
    products: [...products.values()],
    stockAmount: sum((line) => line.stockAmount),
    defectAmount: sum((line) => line.defectAmount),
    soldAmount: sum((line) => line.soldAmount),
    releasedAmount: sum((line) => line.releasedAmount),
    residual: preview.residual,
  };
}
