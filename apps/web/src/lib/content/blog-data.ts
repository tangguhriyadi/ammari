import "server-only";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { getStorefrontProductTiles } from "@ammari/db/storefront";
import { PRODUCTS_CACHE_TAG } from "./product-data";
import type { CachedProductTile } from "./storefront-price";
import { getBlogSlugRedirect, getPublishedBlogPost, getPublishedBlogPostIndex, liveBlogPost, liveBlogPosts, type StorefrontBlogPost, type StorefrontBlogPostSummary } from "@ammari/db/blog";

// The blog's cached storefront reads (docs/plans/blog.md §6.2). Every blog route is
// `force-dynamic`; only these DB reads are cached, by tag, with a 1 h TTL as the floor under the
// admin's revalidation call (apps/admin lib/revalidate.ts `revalidateBlog`, which MUST send these
// exact tag strings: hand-synced like the product and homepage tags).
//
// The cached rows include posts scheduled for LATER and the filter runs per request on the cached
// rows (`liveBlogPosts`), so a scheduled post shows on the first request after its time with no
// job, revalidation or deploy. Nothing here may be returned to a page without that filter.
//
// `unstable_cache` stores JSON, so a cache hit returns every Date as an ISO string while a miss
// returns the Date itself. These functions therefore convert to ISO strings INSIDE the cached
// function, so a hit and a miss have one shape, and revive them after.

/** The listing, the nav/footer flag, "Baca juga", and (S5) the sitemap, llms.txt and RSS. */
export const BLOG_CACHE_TAG = "storefront:blog";

/** One post's page data. */
export function blogPostCacheTag(slug: string): string {
  return `storefront:blog:post:${slug}`;
}

const BLOG_CACHE_REVALIDATE_SECONDS = 3600;

type Jsonified<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] };
type CachedSummary = Jsonified<StorefrontBlogPostSummary>;
type CachedPost = Jsonified<StorefrontBlogPost>;

function reviveSummary<T extends CachedSummary>(post: T): Omit<T, "publishedAt" | "contentUpdatedAt"> & { publishedAt: Date; contentUpdatedAt: Date } {
  return { ...post, publishedAt: new Date(post.publishedAt), contentUpdatedAt: new Date(post.contentUpdatedAt) };
}

/** Every published, non-deleted post, newest first, scheduled ones INCLUDED, no body. */
const readBlogIndex = unstable_cache(
  async (): Promise<CachedSummary[]> => {
    const posts = await getPublishedBlogPostIndex();
    return posts.map((post) => ({ ...post, publishedAt: post.publishedAt.toISOString(), contentUpdatedAt: post.contentUpdatedAt.toISOString() }));
  },
  ["storefront-blog-index"],
  { tags: [BLOG_CACHE_TAG], revalidate: BLOG_CACHE_REVALIDATE_SECONDS },
);

/** The live posts at `now`, newest first. One read per request (`cache`). */
export const getLiveBlogIndex = cache(async (): Promise<StorefrontBlogPostSummary[]> => {
  const posts = (await readBlogIndex()).map(reviveSummary);
  return liveBlogPosts(posts, new Date());
});

/** For the root layout's nav and footer. A failed read hides the links instead of breaking every
 * page (same posture as lib/content/extra-pages-data.ts). */
export const hasLiveBlogPost = cache(async (): Promise<boolean> => {
  try {
    return (await getLiveBlogIndex()).length > 0;
  } catch (error) {
    console.error("blog: failed to read the post index; the Blog nav links are hidden", error);
    return false;
  }
});

/** Thrown inside the cached function for an unknown slug: a rejection is never cached, so a made-up
 * URL costs one DB read and no cache entry, and a post published later shows on its first request. */
class BlogPostNotFound extends Error {}

async function readBlogPost(slug: string): Promise<CachedPost | null> {
  try {
    return await unstable_cache(
      async (postSlug: string): Promise<CachedPost> => {
        const post = await getPublishedBlogPost(postSlug);
        if (!post) throw new BlogPostNotFound(postSlug);
        return { ...post, publishedAt: post.publishedAt.toISOString(), contentUpdatedAt: post.contentUpdatedAt.toISOString() };
      },
      ["storefront-blog-post"],
      { tags: [BLOG_CACHE_TAG, blogPostCacheTag(slug)], revalidate: BLOG_CACHE_REVALIDATE_SECONDS },
    )(slug);
  } catch (error) {
    if (error instanceof BlogPostNotFound) return null;
    throw error;
  }
}

/** A post by its CURRENT slug, only while live (a draft, a scheduled post, a deleted one and an
 * unknown slug are all the same null, so the page answers the same 404 for every one of them). */
export const getLiveBlogPost = cache(async (slug: string): Promise<StorefrontBlogPost | null> => {
  const cached = await readBlogPost(slug);
  return liveBlogPost(cached ? reviveSummary(cached) : null, new Date());
});

async function readBlogRedirect(slug: string): Promise<{ slug: string; publishedAt: string } | null> {
  try {
    return await unstable_cache(
      async (fromSlug: string): Promise<{ slug: string; publishedAt: string }> => {
        const target = await getBlogSlugRedirect(fromSlug);
        if (!target) throw new BlogPostNotFound(fromSlug);
        return { slug: target.slug, publishedAt: target.publishedAt.toISOString() };
      },
      ["storefront-blog-redirect"],
      { tags: [BLOG_CACHE_TAG], revalidate: BLOG_CACHE_REVALIDATE_SECONDS },
    )(slug);
  } catch (error) {
    if (error instanceof BlogPostNotFound) return null;
    throw error;
  }
}

/** The current slug an old one now points at, only while that post is live (a redirect to a draft
 * or scheduled post is a 404, like the post itself). */
export const getLiveBlogRedirect = cache(async (slug: string): Promise<string | null> => {
  const cached = await readBlogRedirect(slug);
  if (!cached) return null;
  return liveBlogPost({ slug: cached.slug, publishedAt: new Date(cached.publishedAt) }, new Date())?.slug ?? null;
});

/** "Produk di artikel ini": the linked products that are still active AND published on the
 * storefront, in the post's order (a hidden one is skipped by the query itself). Cached with the
 * RAW pricing fields (the page prices them per request, like every tile), and tagged with the
 * products tag so any product save refreshes it. */
export const getCachedBlogProductTiles = unstable_cache(
  (productIds: string[]): Promise<CachedProductTile[]> => getStorefrontProductTiles(productIds.map((productId) => ({ productId, fabricColorId: null }))),
  ["storefront-blog-product-tiles"],
  { tags: [PRODUCTS_CACHE_TAG, BLOG_CACHE_TAG], revalidate: BLOG_CACHE_REVALIDATE_SECONDS },
);

/** For the sitemap and llms.txt, which also list products and pages: a failed blog read logs and
 * leaves the blog out instead of turning the whole file into a 500 (same posture as the nav flag). */
export const getLiveBlogIndexOrEmpty = cache(async (): Promise<StorefrontBlogPostSummary[]> => {
  try {
    return await getLiveBlogIndex();
  } catch (error) {
    console.error("blog: failed to read the post index; the blog is left out of this response", error);
    return [];
  }
});
