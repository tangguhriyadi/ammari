import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { checkIn, createdAtOnly, timestamps } from "./columns";
import { products } from "./catalog";
import { staffUsers } from "./rbac";
import {
  BLOG_EXCERPT_MAX_LENGTH,
  BLOG_MAX_LINKED_PRODUCTS,
  BLOG_POST_STATUSES,
  BLOG_SEO_DESCRIPTION_MAX_LENGTH,
  BLOG_SEO_TITLE_MAX_LENGTH,
  BLOG_SLUG_MAX_LENGTH,
  BLOG_SLUG_MIN_LENGTH,
  BLOG_SLUG_PATTERN,
  BLOG_TITLE_MAX_LENGTH,
  type BlogPostStatus,
} from "../blog/rules";

// Blog "Catatan Ammari" (docs/plans/blog.md §3, migration 0084). Three new tables, expand-only:
// nothing in the previous release reads or writes them, and nothing existing is altered.
//
// Limits live in ../blog/rules.ts and are written into the CHECKs below with `sql.raw` (our own
// numeric constants and one fixed regex, never user input: the same reasoning `checkIn` gives).

const n = (value: number) => sql.raw(String(value));

/** Slug CHECK shared by `blog_posts.slug` and `blog_slug_redirects.from_slug`. */
function slugCheck(column: Parameters<typeof checkIn>[0]) {
  return sql`char_length(${column}) between ${n(BLOG_SLUG_MIN_LENGTH)} and ${n(BLOG_SLUG_MAX_LENGTH)} and ${column} ~ '${sql.raw(BLOG_SLUG_PATTERN)}'`;
}

/** One article. A single version (owner answer 1: saving a published post is live; "Pratinjau" is
 * how to check first), so there is no draft/published column pair as info pages have.
 *
 * "Scheduled" is not a status: it is `published` with a future `published_at`, and readers filter
 * by time at request time (isBlogPostLive), so nothing has to flip a row when the time comes.
 *
 * `revision` is the optimistic-concurrency token, bumped by every application write
 * (`UPDATE ... WHERE id = $1 AND revision = $2 RETURNING`). Not `updated_at`: the shared trigger
 * stores microseconds, and a JS Date round-trip keeps only milliseconds, so an equality check on
 * it would never match.
 *
 * `content_updated_at` is bumped by the application only when visible content changes, and feeds
 * `dateModified` and sitemap `lastmod`. `updated_at` (trigger) moves on any write, including a
 * status flip or a product re-order, which must not look like fresh content to a crawler. */
export const blogPosts = pgTable(
  "blog_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    excerpt: text("excerpt").notNull().default(""),
    // Sanitized with @ammari/content-sanitize's sanitizeBlogPostHtml on every save, and again on
    // render. Length-capped there (rejected before parsing); no DB cap on top.
    bodyHtml: text("body_html").notNull().default(""),
    // The ContentImage snapshot (BlogCoverImage, ../blog/rules.ts). Zod-validated on save;
    // parseBlogCoverImage on read.
    coverImage: jsonb("cover_image"),
    // A 1200x630 JPEG generated from the cover on save (S3). Null: fall back to the site OG image.
    ogImageKey: text("og_image_key"),
    seoTitle: text("seo_title"),
    seoDescription: text("seo_description"),
    status: text("status").$type<BlogPostStatus>().notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    revision: integer("revision").notNull().default(1),
    contentUpdatedAt: timestamp("content_updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    // Soft delete. A deleted post is invisible everywhere and frees its slug (owner answer 5).
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
    createdByStaffUserId: uuid("created_by_staff_user_id").references(() => staffUsers.id, { onDelete: "set null" }),
    updatedByStaffUserId: uuid("updated_by_staff_user_id").references(() => staffUsers.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (table) => [
    check("blog_posts_status_check", checkIn(table.status, BLOG_POST_STATUSES)),
    check("blog_posts_slug_check", slugCheck(table.slug)),
    check("blog_posts_title_check", sql`char_length(btrim(${table.title})) between 1 and ${n(BLOG_TITLE_MAX_LENGTH)}`),
    check("blog_posts_excerpt_check", sql`char_length(${table.excerpt}) <= ${n(BLOG_EXCERPT_MAX_LENGTH)}`),
    check(
      "blog_posts_seo_title_check",
      sql`${table.seoTitle} is null or char_length(btrim(${table.seoTitle})) between 1 and ${n(BLOG_SEO_TITLE_MAX_LENGTH)}`,
    ),
    check(
      "blog_posts_seo_description_check",
      sql`${table.seoDescription} is null or char_length(btrim(${table.seoDescription})) between 1 and ${n(BLOG_SEO_DESCRIPTION_MAX_LENGTH)}`,
    ),
    check("blog_posts_cover_image_check", sql`${table.coverImage} is null or jsonb_typeof(${table.coverImage}) = 'object'`),
    check("blog_posts_published_at_check", sql`${table.status} = 'draft' or ${table.publishedAt} is not null`),
    // Backstop for the publish action's Zod rules: a published post always has a cover, an
    // excerpt and a body. Drafts may be saved half-finished.
    check(
      "blog_posts_published_complete_check",
      sql`${table.status} = 'draft' or (${table.coverImage} is not null and btrim(${table.excerpt}) <> '' and btrim(${table.bodyHtml}) <> '')`,
    ),
    check("blog_posts_revision_check", sql`${table.revision} >= 1`),
    // Unique among live posts only, so a soft-deleted post's slug can be reused (owner answer 5).
    uniqueIndex("blog_posts_slug_live_key").on(table.slug).where(sql`${table.deletedAt} is null`),
    // The storefront index: published, not deleted, newest first.
    index("blog_posts_published_at_idx")
      .on(table.publishedAt.desc())
      .where(sql`${table.status} = 'published' and ${table.deletedAt} is null`),
    // The admin list.
    index("blog_posts_updated_at_idx").on(table.updatedAt.desc()).where(sql`${table.deletedAt} is null`),
    index("blog_posts_created_by_staff_user_id_idx").on(table.createdByStaffUserId),
    index("blog_posts_updated_by_staff_user_id_idx").on(table.updatedByStaffUserId),
  ],
);

/** "Produk di artikel ini": 0-4 products per post, in `sort_order`. The DB caps the count itself
 * (sort_order 0..3, UNIQUE per post). Both FKs cascade: a product delete by any release must never
 * fail on a blog link (same reasoning as the analytics FKs). The storefront still shows only active,
 * storefront-published products, so a hidden product drops out without touching this table. */
export const blogPostProducts = pgTable(
  "blog_post_products",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => blogPosts.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    sortOrder: smallint("sort_order").notNull(),
  },
  (table) => [
    primaryKey({ name: "blog_post_products_pkey", columns: [table.postId, table.productId] }),
    uniqueIndex("blog_post_products_post_id_sort_order_key").on(table.postId, table.sortOrder),
    check("blog_post_products_sort_order_check", sql`${table.sortOrder} between 0 and ${n(BLOG_MAX_LINKED_PRODUCTS - 1)}`),
    index("blog_post_products_product_id_idx").on(table.productId),
  ],
);

/** Old slug -> post, written only by the admin's "Ubah slug" action in the same transaction as
 * the slug change (plan §3.3). Points at the post id, never at a slug, so a chain of renames
 * resolves in one hop. A redirect is honoured only while its post is live; the storefront checks
 * the target post, not this row. */
export const blogSlugRedirects = pgTable(
  "blog_slug_redirects",
  {
    fromSlug: text("from_slug").primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => blogPosts.id, { onDelete: "cascade" }),
    ...createdAtOnly(),
  },
  (table) => [check("blog_slug_redirects_from_slug_check", slugCheck(table.fromSlug)), index("blog_slug_redirects_post_id_idx").on(table.postId)],
);

/** Storage keys of images a LIVE post stopped using, waiting out a grace period before their
 * objects are deleted (docs/plans/blog.md S4). The storefront caches a published post for up to an
 * hour (and longer if the admin's revalidation call fails), so a page cached just before a save
 * can still point at the removed image's variants; deleting them at once would show a broken
 * photo until the cache refreshes. The admin records the key here in the save's own transaction
 * (`delete_after` = now + the grace period) and sweeps due rows after later blog writes: lease the
 * row (push `delete_after` forward), delete the objects, then delete the row, so a crash retries.
 * A key put back into a post (an Undo) is removed from here in that save's transaction, and the
 * sweep re-checks that no post still references it before deleting anything. */
export const blogImageDeletions = pgTable(
  "blog_image_deletions",
  {
    storageKey: text("storage_key").primaryKey(),
    deleteAfter: timestamp("delete_after", { withTimezone: true, mode: "date" }).notNull(),
    ...createdAtOnly(),
  },
  (table) => [index("blog_image_deletions_delete_after_idx").on(table.deleteAfter)],
);
