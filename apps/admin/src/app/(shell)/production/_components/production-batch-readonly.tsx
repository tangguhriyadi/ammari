import { formatDate, formatDateTime, formatNumber } from "@ammari/ui/lib";
import type { BatchDetail } from "@/lib/production/queries";
import { FabricColorLabel } from "@/components/fabric-color-label";
import { ColourName, sizeColumnsStyle } from "@/components/production/colour-grid";
import { ProductPanel } from "@/components/production/product-panel";
import { groupLinesByProduct, sizeLabel } from "@/lib/production/group-lines";

export function ProductionBatchReadOnly({ batch }: { batch: BatchDetail }) {
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3 text-base sm:grid-cols-4">
        <div>
          <dt className="text-sm text-neutral-600">Bahan</dt>
          <dd className="text-neutral-900">{batch.fabricName}</dd>
        </div>
        <div>
          <dt className="text-sm text-neutral-600">Tanggal produksi</dt>
          <dd className="text-neutral-900">{formatDate(new Date(batch.producedAt))}</dd>
        </div>
        <div>
          <dt className="text-sm text-neutral-600">Jumlah yard</dt>
          <dd className="text-neutral-900">{batch.fabricYards !== null ? batch.fabricYards : "-"}</dd>
        </div>
        <div>
          <dt className="text-sm text-neutral-600">Diposting pada</dt>
          <dd className="text-neutral-900">
            {batch.postedAt ? formatDateTime(batch.postedAt) : "-"}
            {batch.postedByName ? ` · ${batch.postedByName}` : ""}
          </dd>
        </div>
      </dl>
      {batch.notes && (
        <div>
          <p className="text-sm text-neutral-600">Catatan</p>
          <p className="text-base text-neutral-900">{batch.notes}</p>
        </div>
      )}

      <FabricUsageList batch={batch} />

      <PlannedItems lines={batch.lines} />
    </div>
  );
}

/** "Pemakaian kain" per colour bucket (quantities only; the cost per colour is in
 * BatchCostsSection, behind finance.view_profit). A batch posted before stock per colour has no
 * usage rows: its consumption was one colourless movement, said so instead of an empty list. */
function FabricUsageList({ batch }: { batch: BatchDetail }) {
  if (batch.fabricUsages.length === 0) {
    if (batch.status !== "posted" || batch.fabricYards === null) return null;
    return (
      <p className="text-base text-neutral-700" data-testid="batch-fabric-usage-legacy">
        Kain: {batch.fabricYards} yard (Tanpa warna, sebelum stok per warna)
      </p>
    );
  }
  return (
    <section aria-labelledby="batch-fabric-usage-heading" className="flex flex-col gap-2">
      <h2 id="batch-fabric-usage-heading" className="text-sm text-neutral-600">
        Pemakaian kain
      </h2>
      <ul className="flex flex-wrap gap-2">
        {batch.fabricUsages.map((usage) => (
          <li
            key={usage.fabricColorId ?? "none"}
            data-testid="batch-fabric-usage"
            className="inline-flex items-center gap-2 rounded-full border border-neutral-200 px-3 py-1 text-base"
          >
            <FabricColorLabel name={usage.colorName} hex={usage.colorHex} className="text-base text-neutral-900" testId="batch-fabric-usage-color" />
            <span className="tabular-nums text-neutral-900" data-testid="batch-fabric-usage-yards">
              {usage.yards.toFixed(2)} yard
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The planned SKUs, one panel per product (collapsed unless the batch has a single product), one row
 * per colour, one column per size. */
function PlannedItems({ lines }: { lines: BatchDetail["lines"] }) {
  const groups = groupLinesByProduct(lines);
  return (
    <div className="flex flex-col gap-2" data-testid="batch-planned-items">
      {groups.map((group) => (
        <ProductPanel
          key={group.productId}
          panelKey={group.productId}
          title={group.productName}
          defaultOpen={groups.length === 1}
          testId="planned-product"
          summary={`${formatNumber(group.lines.reduce((sum, line) => sum + line.qty, 0))} pcs`}
        >
          <div className="flex flex-col gap-3">
            {group.colours.map((colour) => (
              <div key={colour.key} data-testid="planned-colour" className="flex flex-col gap-2 md:flex-row md:items-center md:gap-4">
                <ColourName name={colour.colorName} hex={colour.colorHex} className="md:w-44 md:shrink-0" />
                <div className="overflow-x-auto md:flex-1">
                  <div className="grid gap-2" style={sizeColumnsStyle(group.sizes.length)}>
                    {colour.cells.map((cell, index) => (
                      <div key={group.sizes[index]} data-testid={cell ? "planned-size" : undefined} className="min-w-0">
                        {cell && (
                          <>
                            <p className="text-sm text-neutral-600">{sizeLabel(cell.size)}</p>
                            <p className="text-base font-semibold tabular-nums text-neutral-900">{formatNumber(cell.qty)} pcs</p>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </ProductPanel>
      ))}
    </div>
  );
}
