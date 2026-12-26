import type { MetadataRoute } from "next";
import type { StorefrontSitemapData } from "@ammari/db/storefront";
import { isPrivatePath } from "./indexing";

// sitemap.xml contents (docs/plans/seo.md §2). Pure: app/sitemap.ts reads the data and the origin.

type DateLike = Date | string | null;

function toDate(value: DateLike): Date | undefined {
  if (value === null) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** A live blog post as the sitemap needs it. */
export interface SitemapBlogPost {
  slug: string;
  publishedAt: Date;
  contentUpdatedAt: Date;
}

/** When a post last changed for crawlers: its content edit time, never before its publish time. */
export function blogPostLastModified(post: Pick<SitemapBlogPost, "publishedAt" | "contentUpdatedAt">): Date {
  return post.contentUpdatedAt.getTime() > post.publishedAt.getTime() ? post.contentUpdatedAt : post.publishedAt;
}

/** Home, every published info page, every active + published product, each at its canonical URL
 * (no query, no fragment). `lastModified` comes from the data and is left out when unknown rather
 * than invented. Private paths can never appear, even if a future slug collided with one. */
export function buildSitemap(origin: string, data: StorefrontSitemapData, blogPosts: readonly SitemapBlogPost[] = []): MetadataRoute.Sitemap {
  // `blogPosts` are the LIVE posts only (the caller applies the request-time filter), so a draft,
  // a scheduled or a deleted post can never reach this list. /blog is listed only with a post, as
  // it is a 404 otherwise; pagination pages are not listed.
  const blogModified = blogPosts.length > 0 ? new Date(Math.max(...blogPosts.map((post) => blogPostLastModified(post).getTime()))) : undefined;
  const entries: MetadataRoute.Sitemap = [
    { url: `${origin}/`, lastModified: toDate(data.homepagePublishedAt), changeFrequency: "daily", priority: 1 },
    ...data.products.map((product) => ({
      url: `${origin}/products/${encodeURIComponent(product.slug)}`,
      lastModified: toDate(product.updatedAt),
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...data.infoPages.map((page) => ({
      url: `${origin}/${page.slug}`,
      lastModified: toDate(page.publishedAt),
      changeFrequency: "monthly" as const,
      priority: 0.3,
    })),
    ...(blogPosts.length > 0 ? [{ url: `${origin}/blog`, lastModified: blogModified, changeFrequency: "weekly" as const, priority: 0.6 }] : []),
    ...blogPosts.map((post) => ({
      url: `${origin}/blog/${encodeURIComponent(post.slug)}`,
      lastModified: blogPostLastModified(post),
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
  ];
  return entries
    .filter((entry) => !isPrivatePath(new URL(entry.url).pathname))
    .map((entry) => (entry.lastModified === undefined ? { url: entry.url, changeFrequency: entry.changeFrequency, priority: entry.priority } : entry));
}
