// D30 (docs/plans/suppliers-goods-receipt.md §4.4): the tailor may deliver more or fewer pcs than
// planned. Shown as information next to a line, never as an error. Pure and client-safe.

/** "lebih N pcs dari rencana" / "kurang N pcs", or null when on plan. */
export function planDifferenceLabel(planned: number, delivered: number): string | null {
  if (delivered > planned) return `lebih ${delivered - planned} pcs dari rencana`;
  if (delivered < planned) return `kurang ${planned - delivered} pcs`;
  return null;
}
