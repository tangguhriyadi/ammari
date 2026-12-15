import { ORDER_ITEM_CONDITION_NOTE_MAX, ORDER_ITEM_CONDITION_NOTE_MIN, type OrderItemStockSource } from "@ammari/db/schema";

// Defect lines of a manual order (accounting-decisions.md Keputusan 31, docs/plans/suppliers-goods-receipt.md
// D31): UI copy and the client-side check of the condition note. Client-safe (no server imports); the
// server re-checks everything (@ammari/commerce createOrder, the order_items CHECKs).

/** Printed and shown with every defect line (order page, packing pick list, thank-you card). */
export const DEFECT_AS_IS_NOTICE = "Dijual apa adanya — tidak bisa ditukar atau dikembalikan";

export const ORDER_ITEM_STOCK_SOURCE_LABELS: Record<OrderItemStockSource, string> = {
  sellable: "Stok normal",
  defect: "Stok cacat",
};

/** The same rule as @ammari/commerce's conditionNoteProblem, for the form. Null when valid. */
export function conditionNoteFormProblem(note: string): string | null {
  const length = note.trim().length;
  if (length < ORDER_ITEM_CONDITION_NOTE_MIN) return `Catatan kondisi wajib diisi (minimal ${ORDER_ITEM_CONDITION_NOTE_MIN} karakter), misalnya "jahitan lengan lepas".`;
  if (length > ORDER_ITEM_CONDITION_NOTE_MAX) return `Catatan kondisi maksimal ${ORDER_ITEM_CONDITION_NOTE_MAX} karakter.`;
  return null;
}
