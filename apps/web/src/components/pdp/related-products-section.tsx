import type { PricedProductTile } from "@/lib/content/storefront-price";
import { ProductTileGrid } from "@/components/product-tile-grid";

/** docs/design/storefront.md §6 item 10 — "Lengkapi koleksimu", same grid and tile as the
 * homepage. Renders nothing if there's simply no other published product yet. */
export function RelatedProductsSection({ products }: { products: PricedProductTile[] }) {
  if (products.length === 0) return null;

  return (
    <section className="flex flex-col gap-4 py-8">
      <h2 className="font-serif text-2xl font-normal text-ink">Lengkapi koleksimu</h2>
      <ProductTileGrid tiles={products} />
    </section>
  );
}
