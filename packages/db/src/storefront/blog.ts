import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db as defaultDb } from "../client";
import { blogPostProducts, blogPosts, blogSlugRedirects } from "../schema";
import { isBlogPostLive, parseBlogCoverImage, type BlogCoverImage } from "../blog/rules";

// Storefront reads for the blog (docs/plans/blog.md §6.2). Same rules as ./queries.ts: an explicit
// column list on every query, never a bare `.select()`, so a column added to blog_posts later
// (an internal note, say) never reaches a storefront response just because it exists.
//
// These return every PUBLISHED, non-deleted post INCLUDING ones scheduled for later. apps/web
// caches them by tag and filters with isBlogPostLive at request time, which is what makes a
// scheduled post appear on its own (no job, no revalidation, no deploy). The `live*` helpers
// below are that filter; a caller that skips them would leak a scheduled post, so every reader
// must go through one.

type Tx = Parameters<Parameters<typeof defaultDb.transaction>[0]>[0];
type Database = typeof defaultDb | Tx;

/** One post in the listing, sitemap, llms.txt, RSS and "Baca juga". No body. */
export interface StorefrontBlogPostSummary {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  coverImage: BlogCoverImage | null;
  /** The 1200x630 JPEG generated from the cover (link previews, JSON-LD); null until generated. */
  ogImageKey: string | null;
  publishedAt: Date;
  contentUpdatedAt: Date;
}

/** One post's page. `productIds` are the linked products in sort order, unfiltered: the page
 * resolves them through the storefront product query (active + published) and drops the rest. */
export interface StorefrontBlogPost extends StorefrontBlogPostSummary {
  bodyHtml: string;
  seoTitle: string | null;
  seoDescription: string | null;
  productIds: string[];
}

const published = and(eq(blogPosts.status, "published"), isNull(blogPosts.deletedAt));
// Matches blog_posts_published_at_idx (DESC NULLS LAST); id breaks ties so the order is stable.
const newestFirst = [sql`${blogPosts.publishedAt} desc nulls last`, desc(blogPosts.id)];

const summaryColumns = {
  id: blogPosts.id,
  slug: blogPosts.slug,
  title: blogPosts.title,
  excerpt: blogPosts.excerpt,
  coverImage: blogPosts.coverImage,
  ogImageKey: blogPosts.ogImageKey,
  publishedAt: blogPosts.publishedAt,
  contentUpdatedAt: blogPosts.contentUpdatedAt,
};

function toSummary(row: {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  coverImage: unknown;
  ogImageKey: string | null;
  publishedAt: Date | null;
  contentUpdatedAt: Date;
}): StorefrontBlogPostSummary | null {
  // Never null for a published row (blog_posts_published_at_check); skipped rather than trusted.
  if (row.publishedAt === null) return null;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    coverImage: parseBlogCoverImage(row.coverImage),
    ogImageKey: row.ogImageKey,
    publishedAt: row.publishedAt,
    contentUpdatedAt: row.contentUpdatedAt,
  };
}

/** Every published, non-deleted post, newest first, scheduled ones included. */
export async function getPublishedBlogPostIndex(db: Database = defaultDb): Promise<StorefrontBlogPostSummary[]> {
  const rows = await db.select(summaryColumns).from(blogPosts).where(published).orderBy(...newestFirst);
  return rows.flatMap((row) => toSummary(row) ?? []);
}

/** One published, non-deleted post by its current slug (scheduled included), or null. */
export async function getPublishedBlogPost(slug: string, db: Database = defaultDb): Promise<StorefrontBlogPost | null> {
  const [row] = await db
    .select({
      ...summaryColumns,
      bodyHtml: blogPosts.bodyHtml,
      seoTitle: blogPosts.seoTitle,
      seoDescription: blogPosts.seoDescription,
    })
    .from(blogPosts)
    .where(and(published, eq(blogPosts.slug, slug)))
    .limit(1);
  if (!row) return null;
  const summary = toSummary(row);
  if (!summary) return null;
  const links = await db
    .select({ productId: blogPostProducts.productId })
    .from(blogPostProducts)
    .where(eq(blogPostProducts.postId, row.id))
    .orderBy(asc(blogPostProducts.sortOrder));
  return {
    ...summary,
    bodyHtml: row.bodyHtml,
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    productIds: links.map((link) => link.productId),
  };
}

/** Where an old slug points now: the target post's current slug and publish time, only while the
 * target is published and not deleted (scheduled included; the caller applies the time filter, and
 * a redirect to a not-yet-live post must 404 like the post itself). */
export async function getBlogSlugRedirect(
  fromSlug: string,
  db: Database = defaultDb,
): Promise<{ slug: string; publishedAt: Date } | null> {
  const [row] = await db
    .select({ slug: blogPosts.slug, publishedAt: blogPosts.publishedAt })
    .from(blogSlugRedirects)
    .innerJoin(blogPosts, eq(blogPosts.id, blogSlugRedirects.postId))
    .where(and(eq(blogSlugRedirects.fromSlug, fromSlug), published))
    .limit(1);
  // A rename back to an old slug (A -> B -> A) must not leave a redirect from a slug to itself; the
  // admin deletes that row in the rename transaction, and this guard means a leftover one can
  // never become a redirect loop.
  if (!row || row.publishedAt === null || row.slug === fromSlug) return null;
  return { slug: row.slug, publishedAt: row.publishedAt };
}

/** The request-time filter over a cached index: live posts only, order kept. */
export function liveBlogPosts<T extends { publishedAt: Date }>(posts: readonly T[], now: Date): T[] {
  return posts.filter((post) => isBlogPostLive(post.publishedAt, now));
}

/** The request-time filter over one cached post or redirect: null unless it is live now. */
export function liveBlogPost<T extends { publishedAt: Date }>(post: T | null, now: Date): T | null {
  return post && isBlogPostLive(post.publishedAt, now) ? post : null;
}

/** One post for the admin's signed "Pratinjau" page: ANY status (draft, scheduled or published), only
 * a soft-deleted post is refused. The caller must have verified the preview token for this exact id
 * first; nothing here is a public read. Same columns and shape as getPublishedBlogPost. */
export async function getBlogPostForPreview(id: string, db: Database = defaultDb): Promise<StorefrontBlogPost | null> {
  const [row] = await db
    .select({
      ...summaryColumns,
      bodyHtml: blogPosts.bodyHtml,
      seoTitle: blogPosts.seoTitle,
      seoDescription: blogPosts.seoDescription,
      status: blogPosts.status,
    })
    .from(blogPosts)
    .where(and(eq(blogPosts.id, id), isNull(blogPosts.deletedAt)))
    .limit(1);
  if (!row) return null;
  const links = await db
    .select({ productId: blogPostProducts.productId })
    .from(blogPostProducts)
    .where(eq(blogPostProducts.postId, row.id))
    .orderBy(asc(blogPostProducts.sortOrder));
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    coverImage: parseBlogCoverImage(row.coverImage),
    ogImageKey: row.ogImageKey,
    // A draft has no date yet: the preview shows "now", exactly what publishing would stamp.
    publishedAt: row.publishedAt ?? new Date(),
    contentUpdatedAt: row.contentUpdatedAt,
    bodyHtml: row.bodyHtml,
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    productIds: links.map((link) => link.productId),
  };
}
