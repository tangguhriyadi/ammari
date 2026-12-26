import { buildHeroOgImageKey, HERO_OG_IMAGE_HEIGHT, HERO_OG_IMAGE_WIDTH } from "@ammari/db/storefront-settings";
import { isBlogImageKeyUnderPrefix } from "@ammari/content-sanitize";
import type { BlogCoverImage } from "@ammari/db/blog-rules";
import { buildImageUrl } from "@/lib/storage/public-url";

// The one image a blog page shares: og:image, twitter:image and the BlogPosting's `image` all come
// from here, so they can never disagree (docs/plans/blog.md §7.1). Pure, so the choice and the
// key-prefix rule are unit-tested.

export interface BlogOgImage {
  url: string;
  width: number;
  height: number;
  alt: string;
  type: "image/jpeg" | "image/webp";
}

/** The generated 1200x630 JPEG (`<coverKey>/og.jpg`, apps/admin hero-og-image.ts), else the cover's
 * 1600 WebP, else `fallback` (the site image). The JPEG key is accepted only when it is exactly the
 * one derived from this post's own cover under this deploy's prefix: a stale or foreign key never
 * becomes a URL. Uploads store at most 1600px on the long edge, never enlarged. */
export function resolveBlogOgImage(
  post: { ogImageKey: string | null; coverImage: BlogCoverImage | null },
  base: string,
  keyPrefix: string,
  fallback: BlogOgImage,
): BlogOgImage {
  const cover = post.coverImage;
  if (!cover || !isBlogImageKeyUnderPrefix(cover.storageKey, keyPrefix)) return fallback;
  if (post.ogImageKey && post.ogImageKey === buildHeroOgImageKey(cover.storageKey)) {
    return { url: `${base}/${post.ogImageKey}`, width: HERO_OG_IMAGE_WIDTH, height: HERO_OG_IMAGE_HEIGHT, alt: cover.altText, type: "image/jpeg" };
  }
  const scale = Math.min(1, 1600 / Math.max(cover.width, cover.height));
  return {
    url: buildImageUrl(base, cover.storageKey, 1600),
    width: Math.round(cover.width * scale),
    height: Math.round(cover.height * scale),
    alt: cover.altText,
    type: "image/webp",
  };
}
