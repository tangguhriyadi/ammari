import { SIZES } from "@ammari/db/schema";

// Batch SKUs are products x colours x sizes; a batch can hold 18+ of them. This groups a flat
// list into product -> colour -> size so the production pages can show them as one panel per
// product, one row per colour and one column per size. Pure and client-safe.

export interface GroupableLine {
  productId: string;
  productName: string;
  colorName: string;
  colorHex: string | null;
  size: string;
}

export interface ColourRow<T> {
  /** Stable within its product: colour name + hex (lines carry no colour id). */
  key: string;
  colorName: string;
  colorHex: string | null;
  /** The product's sizes, in order; undefined where this colour has no SKU in that size. */
  cells: (T | undefined)[];
}

export interface ProductGroup<T> {
  productId: string;
  productName: string;
  /** Union of the sizes of every colour of the product, in the order the product uses. */
  sizes: string[];
  colours: ColourRow<T>[];
  lines: T[];
}

const SIZE_ORDER: ReadonlyMap<string, number> = new Map(SIZES.map((size, index) => [size, index]));

/** XS, S, M, L, XL, ALLSIZE (the catalogue order); any unknown size goes last, alphabetically. */
export function compareSizes(a: string, b: string): number {
  const rankA = SIZE_ORDER.get(a) ?? Number.MAX_SAFE_INTEGER;
  const rankB = SIZE_ORDER.get(b) ?? Number.MAX_SAFE_INTEGER;
  return rankA !== rankB ? rankA - rankB : a.localeCompare(b);
}

export function sizeLabel(size: string): string {
  return size === "ALLSIZE" ? "All Size" : size;
}

/** Products and colours keep the order in which they first appear in `lines`; sizes are sorted. */
export function groupLinesByProduct<T extends GroupableLine>(lines: readonly T[]): ProductGroup<T>[] {
  const byProduct = new Map<string, { productName: string; lines: T[] }>();
  for (const line of lines) {
    const entry = byProduct.get(line.productId);
    if (entry) entry.lines.push(line);
    else byProduct.set(line.productId, { productName: line.productName, lines: [line] });
  }
  return [...byProduct.entries()].map(([productId, entry]) => {
    const sizes = [...new Set(entry.lines.map((line) => line.size))].sort(compareSizes);
    const byColour = new Map<string, { colorName: string; colorHex: string | null; bySize: Map<string, T> }>();
    for (const line of entry.lines) {
      const key = `${line.colorName}|${line.colorHex ?? ""}`;
      let colour = byColour.get(key);
      if (!colour) {
        colour = { colorName: line.colorName, colorHex: line.colorHex, bySize: new Map() };
        byColour.set(key, colour);
      }
      colour.bySize.set(line.size, line);
    }
    return {
      productId,
      productName: entry.productName,
      sizes,
      colours: [...byColour.entries()].map(([key, colour]) => ({
        key,
        colorName: colour.colorName,
        colorHex: colour.colorHex,
        cells: sizes.map((size) => colour.bySize.get(size)),
      })),
      lines: entry.lines,
    };
  });
}
