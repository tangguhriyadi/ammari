import type { PricedProductTile } from "./storefront-price";
import type { FeatureBlockView, HeroSlideView, HomepageProductRefView, HomepageView, ProductGridView, WhyAmmariView } from "./homepage-view";

// Merges a (pure, DB-free) HomepageView with already-resolved, priced tiles (the result of calling
// @ammari/db/storefront's getStorefrontProductTiles against the refs this module itself collects,
// then ./storefront-price.ts's priceTiles) into the final render-ready model — hrefs computed, dangling
// references (a tile/CTA/linked-product pointing at a deleted/unpublished product) dropped. Kept
// separate from homepage-view.ts (which has zero DB-shaped imports) so that module stays
// trivially unit-testable without even a mock DB client; this one's own tests simply hand it a
// canned `PricedProductTile[]` instead of hitting a real database.

function refKey(ref: { productId: string; fabricColorId: string | null }): string {
  return `${ref.productId}:${ref.fabricColorId ?? ""}`;
}

/** Every distinct product/colour reference embedded in a HomepageView that needs resolving
 * against the live catalog — hero's product CTA target (if any), every grid tile, and the
 * feature block's linked product. Call this BEFORE `getStorefrontProductTiles`, then pass its
 * result into `resolveHomepageView` below. */
export function collectHomepageProductRefs(view: HomepageView): HomepageProductRefView[] {
  const refs: HomepageProductRefView[] = [];
  for (const slide of view.hero?.slides ?? []) {
    if (slide.ctaTarget.type === "product") refs.push(slide.ctaTarget.ref);
  }
  if (view.productGrid) refs.push(...view.productGrid.tiles);
  if (view.featureBlock) refs.push(view.featureBlock.linkedProduct);
  for (const video of view.homeVideo?.videos ?? []) {
    if (video.linkedProduct) refs.push(video.linkedProduct);
  }

  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = refKey(ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Every video id the view references, hero slides and the "Video" section (resolve them with
 * getReadyVideosByIds). */
export function collectHomepageVideoIds(view: HomepageView): string[] {
  return Array.from(
    new Set([
      ...(view.hero?.slides ?? []).flatMap((slide) => (slide.video ? [slide.video.videoId] : [])),
      ...(view.homeVideo?.videos ?? []).map((video) => video.videoId),
    ]),
  );
}

/** A ready hero video, as the carousel needs it. */
export interface ResolvedHeroVideo {
  altText: string;
  storageKey: string;
  renditions: { file: string; mime: string; width: number; height: number }[];
  posterStorageKey: string;
  posterWidth: number | null;
  posterHeight: number | null;
}

export interface ResolvedHeroSlide extends Omit<HeroSlideView, "ctaTarget" | "video"> {
  /** "#koleksi" for an anchor target, or an unresolved/dangling product target (never a dead
   * link to a since-deleted product). */
  ctaHref: string;
  video: ResolvedHeroVideo | null;
}

export interface ResolvedHero {
  /** Never empty: a hero whose every slide dropped out is not rendered at all. */
  slides: ResolvedHeroSlide[];
}

/** A ready video as the homepage needs it (hero slides use the first fields only). */
export interface ReadyVideo extends Omit<ResolvedHeroVideo, "altText"> {
  /** Encoded frame size (after rotation); null when unknown. */
  width: number | null;
  height: number | null;
  durationMs: number;
  /** ISO 8601: the VideoObject uploadDate. */
  uploadedAt: string;
}

/** The ready video data `resolveHomepageView` needs, keyed by video id. */
export type ReadyHeroVideos = ReadonlyMap<string, ReadyVideo>;

/** One ready clip of the "Video" section. */
export interface ResolvedHomeVideoItem extends ReadyVideo {
  id: string;
  description: string;
  /** The linked product page, or null (the clip is then not interactive). A linked product that no
   * longer resolves (unpublished, deleted) drops the link, never the clip. */
  href: string | null;
  productName: string | null;
}

export interface ResolvedHomeVideo {
  title: string;
  subtitle: string;
  /** Never empty: a section whose every clip is not ready is not rendered at all. */
  videos: ResolvedHomeVideoItem[];
}

export interface ResolvedProductGrid extends Omit<ProductGridView, "tiles"> {
  tiles: PricedProductTile[];
}

export interface ResolvedFeatureBlock extends Omit<FeatureBlockView, "linkedProduct"> {
  linkedProduct: PricedProductTile;
  href: string;
}

export interface ResolvedHomepageView {
  hero: ResolvedHero | null;
  productGrid: ResolvedProductGrid | null;
  homeVideo: ResolvedHomeVideo | null;
  featureBlock: ResolvedFeatureBlock | null;
  whyAmmari: WhyAmmariView | null;
}

function productHref(tile: PricedProductTile): string {
  return tile.fabricColorId ? `/products/${tile.slug}?color=${tile.fabricColorId}` : `/products/${tile.slug}`;
}

/** `resolvedTiles` is whatever `getStorefrontProductTiles(collectHomepageProductRefs(view))` (priced)
 * returned — a ref whose product no longer resolves (deleted, deactivated, unpublished since the
 * section was curated) is simply absent from it, per that function's own "skip, never crash"
 * contract. This function turns that into the final render decision: hero falls back its CTA to
 * the "#koleksi" anchor; a grid with zero resolvable tiles, or a feature block whose one linked
 * product didn't resolve, is treated as empty and not rendered at all — same "hidden/empty
 * sections not rendered" rule `buildHomepageView` already applies to the raw CMS content. */
export function resolveHomepageView(view: HomepageView, resolvedTiles: PricedProductTile[], readyVideos: ReadyHeroVideos = new Map()): ResolvedHomepageView {
  const tileByKey = new Map(resolvedTiles.map((tile) => [refKey({ productId: tile.productId, fabricColorId: tile.fabricColorId }), tile]));

  let hero: ResolvedHero | null = null;
  if (view.hero) {
    const slides = view.hero.slides.flatMap((slide): ResolvedHeroSlide[] => {
      const { ctaTarget, video, ...rest } = slide;
      let resolvedVideo: ResolvedHeroVideo | null = null;
      if (video) {
        const ready = readyVideos.get(video.videoId);
        // Still processing, failed or deleted: the slide waits (never an empty box).
        if (!ready) return [];
        resolvedVideo = {
          storageKey: ready.storageKey,
          renditions: ready.renditions,
          posterStorageKey: ready.posterStorageKey,
          posterWidth: ready.posterWidth,
          posterHeight: ready.posterHeight,
          altText: video.altText,
        };
      }
      let ctaHref = "#koleksi";
      if (ctaTarget.type === "product") {
        const resolvedTarget = tileByKey.get(refKey(ctaTarget.ref));
        if (resolvedTarget) ctaHref = productHref(resolvedTarget);
      } else if (ctaTarget.type === "path") {
        ctaHref = ctaTarget.path;
      }
      return [{ ...rest, video: resolvedVideo, ctaHref }];
    });
    if (slides.length > 0) hero = { slides };
  }

  let productGrid: ResolvedProductGrid | null = null;
  if (view.productGrid) {
    const tiles = view.productGrid.tiles.map((ref) => tileByKey.get(refKey(ref))).filter((tile): tile is PricedProductTile => tile !== undefined);
    if (tiles.length > 0) productGrid = { title: view.productGrid.title, tiles };
  }

  let featureBlock: ResolvedFeatureBlock | null = null;
  if (view.featureBlock) {
    const linkedProduct = tileByKey.get(refKey(view.featureBlock.linkedProduct));
    if (linkedProduct) {
      featureBlock = {
        title: view.featureBlock.title,
        subtitle: view.featureBlock.subtitle,
        ctaLabel: view.featureBlock.ctaLabel,
        image: view.featureBlock.image,
        linkedProduct,
        href: productHref(linkedProduct),
      };
    }
  }

  let homeVideo: ResolvedHomeVideo | null = null;
  if (view.homeVideo) {
    const videos = view.homeVideo.videos.flatMap((item): ResolvedHomeVideoItem[] => {
      const ready = readyVideos.get(item.videoId);
      // Still processing, failed or deleted: left out (never an empty box).
      if (!ready) return [];
      const product = item.linkedProduct ? tileByKey.get(refKey(item.linkedProduct)) : undefined;
      return [{ ...ready, id: item.videoId, description: item.description, href: product ? `/products/${product.slug}` : null, productName: product?.name ?? null }];
    });
    if (videos.length > 0) homeVideo = { title: view.homeVideo.title, subtitle: view.homeVideo.subtitle, videos };
  }

  return { hero, productGrid, homeVideo, featureBlock, whyAmmari: view.whyAmmari };
}
