import { isBlogImageKeyUnderPrefix, renderBlogPostHtml, type BlogImageResolver } from "@ammari/content-sanitize";
import { buildContentImageSrcSet, buildImageUrl } from "@/lib/storage/public-url";

// The post body as it reaches the page (docs/plans/blog.md §6.1, S4). Pure: the storage base URL
// and this deploy's key prefix are passed in, so the rules are unit-tested.
//
// What is guaranteed here, on top of the sanitizer:
// - an image URL is built ONLY from a key that is exactly `<this deploy's S3_KEY_PREFIX>content/blog/
//   <postId>/<imageId>`: a body saved on dev can never name a prod object, nor the reverse (the
//   sanitizer accepts any prefix segments, it cannot know the deploy). A refused key drops that image
//   and is logged once per render, never silently;
// - srcset uses the REAL variant widths (contentVariantWidth), never a 1600 that is really 1200;
// - width/height come from the stored dimensions, so the image's box exists before it loads (CLS 0);
// - link rel/target are set by the renderer, never taken from input (renderBlogPostHtml).

/** Where a body image is shown: the reading column is ~680px wide, full width below that. */
export const BLOG_BODY_IMAGE_SIZES = "(min-width: 720px) 680px, calc(100vw - 32px)";

export function renderBlogBody(
  html: string,
  options: { storageBaseUrl: string; keyPrefix: string; onRefusedImage?: (key: string) => void },
): string {
  const resolveImage: BlogImageResolver = ({ key, width, height, sizes }) => {
    if (!isBlogImageKeyUnderPrefix(key, options.keyPrefix)) {
      options.onRefusedImage?.(key);
      return null;
    }
    return {
      src: buildImageUrl(options.storageBaseUrl, key, 1600),
      srcset: buildContentImageSrcSet(options.storageBaseUrl, key, { width, height, sizes }),
      sizes: BLOG_BODY_IMAGE_SIZES,
    };
  };
  return renderBlogPostHtml(html, { resolveImage });
}
