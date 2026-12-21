import type { PricedProductTile } from "@/lib/content/storefront-price";
import { ProductTile } from "@/components/product-tile";

/** The one product grid (2/3/4 columns, 2px column gap) for the homepage's collection and the
 * PDP's "Lengkapi koleksimu", so a tile has the same width, gaps and image `sizes` in both. */
export function ProductTileGrid({ tiles, priorityCount = 0 }: { tiles: PricedProductTile[]; priorityCount?: number }) {
  return (
    <div className="grid grid-cols-2 gap-x-[2px] gap-y-5 md:grid-cols-3 xl:grid-cols-4" data-testid="product-tile-grid">
      {tiles.map((tile, index) => (
        <ProductTile key={`${tile.productId}:${tile.fabricColorId ?? ""}`} tile={tile} imagePriority={index < priorityCount} />
      ))}
    </div>
  );
}
