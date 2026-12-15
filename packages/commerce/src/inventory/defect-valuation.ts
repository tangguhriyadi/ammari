// Defect outflow valuation (docs/plans/suppliers-goods-receipt.md §4.2, §10 R1) — pure, integer-only.
// Shared by apps/admin's dispositions (return to the tailor/supplier, Hibah, Dibuang) and by the
// commerce sale of defect units through a manual order (D31), so every outflow of a source line is
// valued by one rule. A return, a release or a sale is valued at its SOURCE LINE's own defect value,
// never at the item's pooled defect average: two batches of the same SKU at different HPP keep their
// own values, so nothing moves between documents.
//
// Same cumulative-rounding shape as a receipt slice: the line's net rejects are the "total", the
// line's net outflows are what is already "settled", and each outflow is the cumulative target minus
// the value actually booked. Partial outflows over any number of steps sum to EXACTLY the line's
// reject value when its defects are fully gone, reversals (exact negations) are absorbed by the next
// outflow, and the cumulative value after k units does not depend on the step sizes.

/** Quantities are numeric(10,2): integer hundredths ("centi-units") before any arithmetic. */
export function toCentiQty(qty: number): bigint {
  if (!Number.isFinite(qty)) throw new Error(`invalid quantity: ${qty}`);
  return BigInt(Math.round(qty * 100));
}

/** round(numerator / denominator), half up, for numerator >= 0 and denominator > 0. */
function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator + denominator) / (2n * denominator);
}

/** roundHalfUp(total × settled / ordered); exactly `totalAmount` at settled = ordered. */
export function cumulativeValue(totalAmount: number, qtyOrderedCenti: bigint, settledCenti: bigint): number {
  if (!Number.isSafeInteger(totalAmount) || totalAmount < 0) throw new Error(`invalid total amount: ${totalAmount}`);
  if (qtyOrderedCenti <= 0n) throw new Error("qty ordered must be positive");
  if (settledCenti < 0n || settledCenti > qtyOrderedCenti) throw new Error("settled quantity out of range");
  return Number(divideRoundHalfUp(BigInt(totalAmount) * settledCenti, qtyOrderedCenti));
}

export interface LineDefectTotals {
  /** Net qty rejected on the line: 'reject' rows plus their reversals. */
  rejectedQty: number;
  /** Net value of those rows (>= 0: reversals negate exactly). */
  rejectedValue: number;
  /** Net qty that left the line: 'return_out' / 'dispose' / 'sale' rows plus their reversals, as a
   * positive number. */
  outQty: number;
  /** Net value of those rows, as a positive number. A 'revaluation' row (D-30, qty 0) counts here with
   * its own sign, so rejectedValue − outValue is always the value the line holds. */
  outValue: number;
  /** The line has a 'revaluation' row (a production batch close or reopen, D-30): its held value no
   * longer sits on the cumulative target of its rejects, so outflows are valued proportionally to what
   * it holds instead. Absent = false. */
  revalued?: boolean;
}

/** The value (positive: what leaves the defect ledger; the row stores its negation) of an outflow of
 * `qty` from a line.
 *
 * - The outflow that empties the line takes exactly the held value (rejectedValue − outValue), so a
 *   line at 0 held is at Rp 0, whatever happened before.
 * - Otherwise: cumulativeValue(rejectedValue, rejectedQty, outQty + qty) − outValue, clamped to
 *   [0, held value]. The clamp never binds for rows written by this rule; it exists for rows written
 *   before R1 at the pooled average (dev data only). */
export function lineOutflowValue(totals: LineDefectTotals, qty: number): number {
  const now = toCentiQty(qty);
  const rejected = toCentiQty(totals.rejectedQty);
  const out = toCentiQty(totals.outQty);
  const held = rejected - out;
  if (now <= 0n) throw new Error("outflow quantity must be positive");
  if (now > held) throw new Error("outflow exceeds the line's held defect quantity");
  const heldValue = totals.rejectedValue - totals.outValue;
  if (now === held) return heldValue;
  if (totals.revalued) {
    // D-30: held value × q / held, half up, in integers; the outflow that empties the line takes the rest.
    const proportional = (2n * BigInt(Math.max(heldValue, 0)) * now + held) / (2n * held);
    return Math.min(Number(proportional), Math.max(heldValue, 0));
  }
  const target = cumulativeValue(totals.rejectedValue, rejected, out + now) - totals.outValue;
  return Math.min(Math.max(target, 0), Math.max(heldValue, 0));
}

/** FIFO allocation of a sale of `qty` whole pcs over the source lines that still hold defects of the
 * SKU (oldest line first). Null when the lines hold less than `qty` in total. Pure. */
export function allocateDefectSale<Line extends { held: number }>(lines: readonly Line[], qty: number): { line: Line; qty: number }[] | null {
  if (!Number.isInteger(qty) || qty <= 0) throw new Error("sale quantity must be a positive whole number");
  const taken: { line: Line; qty: number }[] = [];
  let left = qty;
  for (const line of lines) {
    if (left === 0) break;
    const take = Math.min(left, Math.floor(line.held));
    if (take <= 0) continue;
    taken.push({ line, qty: take });
    left -= take;
  }
  return left === 0 ? taken : null;
}
