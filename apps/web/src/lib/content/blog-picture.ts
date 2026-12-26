import { isBlogImageKeyUnderPrefix } from "@ammari/content-sanitize";
import type { BlogCoverImage } from "@ammari/db/blog-rules";
import { buildContentImageSrcSet, buildImageUrl } from "@/lib/storage/public-url";
import { FEATURE_BLOCK_DESKTOP_MEDIA, type FeatureBlockPicture } from "./feature-block-picture";

// The blog cover's <picture> (docs/plans/blog.md §6.1, §6.3). Pure, so srcset/sizes and the
// key-prefix rule are unit-tested. Same shape as the homepage feature block's picture: with an
// optional phone crop ("Foto versi HP") it takes over below `md` through a <source>, otherwise one
// <img> serves every width. Every srcset carries the REAL variant widths (never a 1600 that is
// really 1200). The box around it has a fixed aspect ratio (the component's), so the photo arriving
// never shifts the layout.

/** Where the cover is shown. Each has its own `sizes`, matching the container it sits in. */
export type BlogCoverLayout = "post" | "hero" | "card";

const SIZES: Record<BlogCoverLayout, { desktop: string; mobile: string }> = {
  // The post's cover: the 1440px container minus its 40px gutters on desktop, edge to edge minus the gutters on phones.
  post: { desktop: "(min-width: 1440px) 1360px, calc(100vw - 80px)", mobile: "calc(100vw - 32px)" },
  hero: { desktop: "(min-width: 1440px) 1360px, calc(100vw - 80px)", mobile: "calc(100vw - 32px)" },
  // A grid card: 1 column on phones, 2 from md, 3 from lg (minus gutters and the gap, rounded up).
  card: { desktop: "(min-width: 1024px) 33vw, (min-width: 768px) 50vw, calc(100vw - 32px)", mobile: "calc(100vw - 32px)" },
};

/** `storageKey` must be this deploy's own blog image (`<S3_KEY_PREFIX>content/blog/<post>/<image>`):
 * a cover whose key is anything else (a stored row from another deploy, say) renders no picture
 * rather than a URL into somewhere else. Null = nothing to show, and the caller shows its placeholder. */
export function buildBlogCoverPicture(base: string, cover: BlogCoverImage, layout: BlogCoverLayout, keyPrefix: string): FeatureBlockPicture | null {
  if (!isBlogImageKeyUnderPrefix(cover.storageKey, keyPrefix)) return null;
  const sizes = SIZES[layout];
  const desktop = {
    srcSet: buildContentImageSrcSet(base, cover.storageKey, { width: cover.width, height: cover.height, sizes: cover.sizes }),
    sizes: sizes.desktop,
  };
  const mobileKey = layout === "card" ? null : cover.mobileStorageKey;
  if (!mobileKey || !isBlogImageKeyUnderPrefix(mobileKey, keyPrefix)) {
    return { source: null, img: { src: buildImageUrl(base, cover.storageKey, 1600), ...desktop, width: cover.width, height: cover.height } };
  }
  return {
    source: { media: FEATURE_BLOCK_DESKTOP_MEDIA, ...desktop },
    img: {
      src: buildImageUrl(base, mobileKey, 1600),
      srcSet: buildContentImageSrcSet(base, mobileKey, { width: cover.mobileWidth, height: cover.mobileHeight, sizes: cover.mobileSizes }),
      sizes: sizes.mobile,
      width: cover.mobileWidth ?? undefined,
      height: cover.mobileHeight ?? undefined,
    },
  };
}

/** True when the cover has a usable phone crop in this deploy, so the box takes the portrait ratio below `md`. */
export function hasBlogMobileCover(cover: BlogCoverImage, keyPrefix: string): boolean {
  return cover.mobileStorageKey !== null && isBlogImageKeyUnderPrefix(cover.mobileStorageKey, keyPrefix);
}
