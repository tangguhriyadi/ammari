import { parseDecimalQuantity } from "./decimal-quantity";

// One production-batch receive cell: "Bagus" (into sellable stock) and "Cacat" (into defect stock)
// for a single SKU. Whole pcs only. Client-safe; the server action re-checks inside its lock.

/** 0 when blank or zero, null when invalid (not a whole number). */
export function parseBatchQty(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "" || /^0+(\.0+)?$/.test(trimmed)) return 0;
  const qty = parseDecimalQuantity(trimmed);
  if (qty === null || !Number.isInteger(qty)) return null;
  return qty;
}

export interface BatchCellError {
  message: string;
  good: boolean;
  defect: boolean;
}

/** `outstanding` is the pcs left on a capped (costed on planned pcs) batch; `noCap` batches take any
 * quantity (D30) and only check that both inputs are whole numbers. */
export function batchCellError(params: { good: string; defect: string; outstanding: number; noCap: boolean }): BatchCellError | null {
  const good = parseBatchQty(params.good);
  const defect = parseBatchQty(params.defect);
  if (good === null) return { message: "Jumlah bagus harus bilangan bulat.", good: true, defect: false };
  if (defect === null) return { message: "Jumlah cacat harus bilangan bulat.", good: false, defect: true };
  if (params.noCap) return null;
  if (good + defect > params.outstanding) {
    return defect > 0
      ? { message: `Bagus ditambah cacat melebihi sisa batch (${params.outstanding} pcs).`, good: true, defect: true }
      : { message: `Melebihi sisa batch (${params.outstanding} pcs).`, good: true, defect: false };
  }
  return null;
}
