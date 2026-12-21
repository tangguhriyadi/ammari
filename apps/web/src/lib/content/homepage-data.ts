import "server-only";
import { unstable_cache } from "next/cache";
import {
  getPublishedHeroOgImage,
  getPublishedHomepageContent,
  getReadyVideosByIds,
  getStorefrontProductTiles,
  type StorefrontVideo,
  type StorefrontProductTileRef,
} from "@ammari/db/storefront";
import type { CachedProductTile } from "./storefront-price";
import type { ReadyHeroVideos } from "./homepage-resolve";

// `/` (app/page.tsx) is `dynamic = "force-dynamic"` — Next never attempts to prerender it at
// `next build` (where the DB is unreachable, see apps/web/Dockerfile), so there is no stale
// build-time snapshot to serve after a fresh deploy. That means this page now re-runs on every
// request, so the DB reads it needs are cached HERE instead, with `unstable_cache`, to avoid a
// query on every single request. This tag is the ONLY thing that invalidates that cache before
// its 1h TTL — apps/admin's own copy (apps/admin/src/lib/revalidate.ts) MUST use this exact
// string; keep the two in sync by hand (same posture this codebase already takes for the
// "x-revalidate-secret" header name shared between apps/web's /api/revalidate route and
// apps/admin's caller).
export const HOMEPAGE_CACHE_TAG = "storefront:homepage";

const HOMEPAGE_CACHE_REVALIDATE_SECONDS = 3600;

export const getCachedPublishedHomepageContent = unstable_cache(
  () => getPublishedHomepageContent(),
  ["storefront-homepage-content"],
  { tags: [HOMEPAGE_CACHE_TAG], revalidate: HOMEPAGE_CACHE_REVALIDATE_SECONDS },
);

// Tagged the same as the homepage content above (not a per-product tag): apps/admin already
// calls revalidateProductSlug() unconditionally on every product save regardless of whether that
// product is actually referenced by a homepage tile (see that function's own doc comment), so
// reusing one shared tag here preserves that same conservative "any product save refreshes the
// homepage" behavior without the admin side needing to know which products the homepage
// currently references.
//
// The tiles carry RAW pricing (docs/plans/product-discount.md §7), typed `CachedProductTile`
// because a cache hit returns the discount window as ISO strings; the page prices them per request
// (storefront-price.ts's priceTiles), so a discount starting or ending needs no revalidation.
export const getCachedHomepageProductTiles = unstable_cache(
  (refs: StorefrontProductTileRef[]): Promise<CachedProductTile[]> => getStorefrontProductTiles(refs),
  ["storefront-homepage-tiles"],
  { tags: [HOMEPAGE_CACHE_TAG], revalidate: HOMEPAGE_CACHE_REVALIDATE_SECONDS },
);

// The Hero-derived OG image (lib/content/site-og-image.ts) changes only when the homepage is
// published, which is exactly what this tag is revalidated on, so it shares it.
export const getCachedPublishedHeroOgImage = unstable_cache(
  () => getPublishedHeroOgImage(),
  ["storefront-hero-og-image"],
  { tags: [HOMEPAGE_CACHE_TAG], revalidate: HOMEPAGE_CACHE_REVALIDATE_SECONDS },
);

/** Ready homepage videos by id, hero slides and the "Video" section
 * (docs/plans/hero-carousel-and-product-video.md §4, §14). Same tag as the rest of the homepage:
 * the admin revalidates it when a homepage video becomes ready. */
export const getCachedReadyHeroVideos = unstable_cache(
  (ids: string[]): Promise<StorefrontVideo[]> => getReadyVideosByIds(ids),
  ["storefront-homepage-hero-videos"],
  { tags: [HOMEPAGE_CACHE_TAG], revalidate: HOMEPAGE_CACHE_REVALIDATE_SECONDS },
);

/** The map `resolveHomepageView` takes. */
export function readyHeroVideoMap(videos: readonly StorefrontVideo[]): ReadyHeroVideos {
  return new Map(
    videos.map((video) => [
      video.id,
      {
        storageKey: video.storageKey,
        renditions: video.renditions.map(({ file, mime, width, height }) => ({ file, mime, width, height })),
        posterStorageKey: video.posterStorageKey,
        posterWidth: video.posterWidth,
        posterHeight: video.posterHeight,
        width: video.width,
        height: video.height,
        durationMs: video.durationMs,
        uploadedAt: video.uploadedAt,
      },
    ]),
  );
}
