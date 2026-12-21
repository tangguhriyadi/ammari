import type { ResolvedProductGrid } from "@/lib/content/homepage-resolve";
import { Container } from "@/components/container";
import { ProductTileGrid } from "@/components/product-tile-grid";

/** docs/design/storefront.md §5 item 2 — H2 + count, 2/3/4-column responsive grid. `id="koleksi"`
 * is the hero's anchor-CTA scroll target. */
export function ProductGridSection({ grid }: { grid: ResolvedProductGrid }) {
  return (
    <section id="koleksi" className="scroll-mt-14 py-10 md:py-14">
      <Container>
        <div className="mb-6 flex items-baseline justify-between gap-4">
          <h2 className="font-serif text-2xl font-normal text-ink">{grid.title}</h2>
          <p className="text-[15px] text-ink-muted">{grid.tiles.length} produk</p>
        </div>
        <ProductTileGrid tiles={grid.tiles} priorityCount={2} />
      </Container>
    </section>
  );
}
