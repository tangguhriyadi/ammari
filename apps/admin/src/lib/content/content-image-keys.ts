import type { HomepageSectionKey } from "@ammari/db/schema";

/** Stored on a homepage section's `*_content.image.storageKey` (or `.mobileStorageKey`) — the
 * directory-like prefix, WITHOUT a size or extension, mirroring
 * apps/admin/src/lib/products/image-keys.ts's `buildImageStorageKey` exactly (same shape, just
 * rooted under `content/{sectionKey}/` instead of `products/{productId}/` — docs/plans/
 * storefront-cms.md's "Image uploads" section). The actual per-size object key is built by that
 * same module's `buildImageObjectKey`, reused unchanged — it's generic over any storage key
 * prefix, not products-specific. */
export function buildContentImageStorageKey(params: { keyPrefix: string; sectionKey: HomepageSectionKey; imageId: string }): string {
  return `${params.keyPrefix}content/${params.sectionKey}/${params.imageId}`;
}

/** A blog image (cover or inline, docs/plans/blog.md §1): `content/blog/<postId>/<imageId>`, the
 * shape `BLOG_IMAGE_KEY_PATTERN` (@ammari/content-sanitize) accepts in a body. Keyed by post id,
 * which is why images can only be added once the post has been saved. */
export function buildBlogImageStorageKey(params: { keyPrefix: string; postId: string; imageId: string }): string {
  return `${params.keyPrefix}content/blog/${params.postId}/${params.imageId}`;
}
