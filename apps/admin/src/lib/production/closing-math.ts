import type { CostComponentType } from "@ammari/db/schema";
import { allocateBatchHpp } from "./batch-hpp";

// "Tutup batch" for a batch costed on delivered pcs (docs/plans/suppliers-goods-receipt.md §4.4, D30,
// accounting-decisions.md Keputusan 30). Pure, integer-only: the close and its reopen write exactly
// what these return, and the close dialog previews the same numbers.

export interface ClosingCostLine {
  costType: CostComponentType;
  /** The per-pcs rate of a variable line; the flat amount of a fixed one. */
  unitPrice: number;
  /** A fixed line's total (quantity 1 × unit price). */
  total: number;
  /** "Berlaku untuk" (0047): null = every product. */
  productId: string | null;
}

export interface ClosingLineInput {
  lineId: string;
  sku: string;
  productId: string;
  /** The provisional HPP/pcs every receipt of this line was valued at (unit_cost_amount). */
  provisionalUnitCost: number;
  /** Net pcs accepted into sellable stock. */
  accepted: number;
  /** Pcs still held in defect stock from this line, and the value they carry. */
  held: number;
  heldValue: number;
  /** Net pcs released (lelang / hibah / dibuang). */
  released: number;
  /** Net defect pcs sold to customers through manual orders (D31): "already sold", like sold
   * sellable pcs, so their difference goes to 5-1101. */
  defectSold: number;
}

export interface ClosingLineAmounts {
  lineId: string;
  sku: string;
  provisionalUnitCost: number;
  finalUnitCost: number;
  deliveredQty: number;
  acceptedQty: number;
  inStockQty: number;
  heldQty: number;
  releasedQty: number;
  /** Defect pcs already sold through a manual order (D31). */
  defectSoldQty: number;
  /** 1-1504 (stock revaluation row). */
  stockAmount: number;
  /** 5-1101 (already sold, shipped or not: sellable pcs and, D31, defect pcs sold through a manual order). */
  soldAmount: number;
  /** 1-1506 (defect revaluation row). */
  defectAmount: number;
  /** 6-4103 (defects already released). */
  releasedAmount: number;
}

export interface ClosingComputation {
  deliveredPcs: number;
  /** Fabric + accessories + fixed lines + variable lines at delivered pcs. */
  totalCost: number;
  /** Σ variable lines at delivered pcs (the tailor's fee, every payee). */
  feeTotal: number;
  /** Final HPP/pcs per product (absent when the product delivered nothing). */
  finalByProduct: Map<string, number>;
  lines: ClosingLineAmounts[];
  /** Σ of every line amount: what the close moves out of WIP into the accounts above. */
  adjustmentTotal: number;
}

const delivered = (line: ClosingLineInput) => line.accepted + line.held + line.released + line.defectSold;

/** The close (§4.4): final HPP over delivered pcs per product (allocateBatchHpp, the 0047 rule), and per
 * line the revaluation of its delivered pcs from the provisional to the final HPP. `onHandBySku` is
 * the SKU's sellable balance now (read under the variant lock): its units are this batch's first, up
 * to what the line accepted; the rest of the accepted pcs were sold. */
export function computeClose(params: {
  materialCost: number;
  costLines: readonly ClosingCostLine[];
  lines: readonly ClosingLineInput[];
  onHandBySku: ReadonlyMap<string, number>;
}): ClosingComputation {
  const pcsByProduct = new Map<string, number>();
  for (const line of params.lines) pcsByProduct.set(line.productId, (pcsByProduct.get(line.productId) ?? 0) + delivered(line));
  const deliveredPcs = [...pcsByProduct.values()].reduce((sum, pcs) => sum + pcs, 0);
  const totalPcs = deliveredPcs;

  let feeTotal = 0;
  const hppLines = params.costLines.map((line) => {
    if (line.costType === "fixed") {
      // A fixed line for a product that delivered nothing is spread over the whole batch.
      const productId = line.productId !== null && (pcsByProduct.get(line.productId) ?? 0) > 0 ? line.productId : null;
      return { productId, total: line.total };
    }
    const pcs = line.productId === null ? totalPcs : (pcsByProduct.get(line.productId) ?? 0);
    const total = pcs * line.unitPrice;
    feeTotal += total;
    return { productId: pcs > 0 ? line.productId : null, total };
  });
  const totalCost = params.materialCost + hppLines.reduce((sum, line) => sum + line.total, 0);

  const finalByProduct = new Map<string, number>();
  if (deliveredPcs > 0) {
    const allocation = allocateBatchHpp({
      materialCost: params.materialCost,
      costLines: hppLines,
      products: [...pcsByProduct.entries()].map(([productId, pcs]) => ({ productId, pcs })),
    });
    for (const product of allocation.products) finalByProduct.set(product.productId, product.unitCostAmount);
  }

  const lines = params.lines.map((line): ClosingLineAmounts => {
    const finalUnitCost = finalByProduct.get(line.productId) ?? line.provisionalUnitCost;
    const d = finalUnitCost - line.provisionalUnitCost;
    const inStock = Math.max(0, Math.min(line.accepted, params.onHandBySku.get(line.sku) ?? 0));
    return {
      lineId: line.lineId,
      sku: line.sku,
      provisionalUnitCost: line.provisionalUnitCost,
      finalUnitCost,
      deliveredQty: delivered(line),
      acceptedQty: line.accepted,
      inStockQty: inStock,
      heldQty: line.held,
      releasedQty: line.released,
      defectSoldQty: line.defectSold,
      stockAmount: inStock * d,
      soldAmount: (line.accepted - inStock + line.defectSold) * d,
      defectAmount: line.held * finalUnitCost - line.heldValue,
      releasedAmount: line.released * d,
    };
  });
  return { deliveredPcs, totalCost, feeTotal, finalByProduct, lines, adjustmentTotal: sumAmounts(lines) };
}

export function sumAmounts(lines: readonly Pick<ClosingLineAmounts, "stockAmount" | "soldAmount" | "defectAmount" | "releasedAmount">[]): number {
  return lines.reduce((sum, line) => sum + line.stockAmount + line.soldAmount + line.defectAmount + line.releasedAmount, 0);
}

/** The reopen of a close (§4.4): per line, stock back to the provisional HPP for the units of the close's
 * in-stock share still on hand, held defects back to held × provisional, and the rest of each part
 * of the close through the same accounts, so per line the reopen totals exactly −(the close).
 *
 * D31: the defect part of the rest splits between 5-1101 and 6-4103. Every defect pc that was sold at
 * the close, or is sold now, takes its difference back through 5-1101 (a sale after the close left
 * defect stock at the final HPP, a sale before it was revalued through 5-1101 by the close, and a sale
 * cancelled after the close leaves that close difference on 5-1101 until now); whatever defect rest
 * remains (releases) goes back through 6-4103, as before. */
export function computeReopen(params: {
  close: readonly ClosingLineAmounts[];
  onHandBySku: ReadonlyMap<string, number>;
  heldNowByLine: ReadonlyMap<string, { held: number; heldValue: number; sold?: number }>;
}): ClosingLineAmounts[] {
  return params.close.map((line) => {
    const d = line.finalUnitCost - line.provisionalUnitCost;
    const inStock = Math.max(0, Math.min(line.inStockQty, params.onHandBySku.get(line.sku) ?? 0));
    const stockAmount = -inStock * d;
    const now = params.heldNowByLine.get(line.lineId) ?? { held: 0, heldValue: 0, sold: 0 };
    const heldQty = Math.min(now.held, line.heldQty);
    const defectAmount = now.held * line.provisionalUnitCost - now.heldValue;
    const closeDefectSold = line.defectSoldQty ?? 0;
    const defectDeliveredRest = Math.max(0, line.deliveredQty - line.acceptedQty - heldQty);
    const defectSoldQty = Math.min(Math.max(closeDefectSold, now.sold ?? 0), defectDeliveredRest);
    // The close's own defect-sold difference sits inside its soldAmount (5-1101).
    const closeDefectSoldAmount = closeDefectSold * d;
    const defectSoldAmount = -defectSoldQty * d;
    return {
      ...line,
      inStockQty: inStock,
      heldQty,
      releasedQty: defectDeliveredRest - defectSoldQty,
      defectSoldQty,
      stockAmount,
      soldAmount: -(line.stockAmount + line.soldAmount - closeDefectSoldAmount) - stockAmount + defectSoldAmount,
      defectAmount,
      releasedAmount: -(line.defectAmount + line.releasedAmount + closeDefectSoldAmount) - defectAmount - defectSoldAmount,
    };
  });
}
