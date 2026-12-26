// Blog "Catatan Ammari" (docs/plans/blog.md §3). Pure constants and helpers with no drizzle or
// server imports, so the admin's client-side form, apps/web and the schema (schema/blog.ts, whose
// CHECKs are built from these same values) share one source and can never drift apart.

export const BLOG_POST_STATUSES = ["draft", "published"] as const;
export type BlogPostStatus = (typeof BLOG_POST_STATUSES)[number];

export const BLOG_SLUG_MIN_LENGTH = 3;
export const BLOG_SLUG_MAX_LENGTH = 80;
/** Lowercase ASCII words joined by single hyphens. Lowercase-only is what makes a plain `text`
 * unique index case-insensitive in effect, so the column needs no citext (and a citext `~` would
 * match case-insensitively and let "Gamis" through this very CHECK). */
export const BLOG_SLUG_PATTERN = "^[a-z0-9]+(-[a-z0-9]+)*$";
const BLOG_SLUG_REGEX = new RegExp(BLOG_SLUG_PATTERN);

export const BLOG_TITLE_MAX_LENGTH = 120;
export const BLOG_EXCERPT_MAX_LENGTH = 200;
export const BLOG_SEO_TITLE_MAX_LENGTH = 70;
export const BLOG_SEO_DESCRIPTION_MAX_LENGTH = 160;
/** The DB enforces this too: `blog_post_products.sort_order` is CHECKed to 0..MAX-1 and UNIQUE per
 * post, so a fifth link cannot exist whatever the application does. */
export const BLOG_MAX_LINKED_PRODUCTS = 4;

export function isValidBlogSlug(slug: string): boolean {
  return slug.length >= BLOG_SLUG_MIN_LENGTH && slug.length <= BLOG_SLUG_MAX_LENGTH && BLOG_SLUG_REGEX.test(slug);
}

export const BLOG_SITE_NAME = "Ammari";

/** A trailing "| Ammari" (the pipe form the site template adds), in any spacing or case. */
const TRAILING_SITE_NAME = /\s*[|\uFF5C]\s*ammari\s*$/i;

/** A title with every trailing "| Ammari" removed, because the page title template appends one
 * itself (a seo_title typed as "Gamis Syar'i | Ammari" would otherwise render "... | Ammari | Ammari"). */
export function stripSiteNameSuffix(title: string): string {
  let result = title.trim();
  for (let guard = 0; guard < 10 && TRAILING_SITE_NAME.test(result); guard += 1) result = result.replace(TRAILING_SITE_NAME, "").trim();
  return result;
}

/** The title a post carries into <title>/og:title: the SEO title, else the post title, with the
 * site suffix stripped. A SEO title that is nothing but the suffix falls back to the post title. */
export function blogDisplayTitle(seoTitle: string | null | undefined, title: string): string {
  return stripSiteNameSuffix(seoTitle ?? "") || stripSiteNameSuffix(title) || title.trim();
}

/** The final <title>, as Google shows it: the display title plus the site template's " | Ammari". */
export function blogPageTitle(seoTitle: string | null | undefined, title: string): string {
  return `${blogDisplayTitle(seoTitle, title)} | ${BLOG_SITE_NAME}`;
}

/** A published post is visible from its `published_at` on; a later one is "scheduled". Every
 * storefront reader applies this at request time, on rows cached with future dates included, so a
 * scheduled post appears without a job, a revalidation or a deploy (plan §6.2). The boundary is
 * inclusive: a post due exactly now is live. */
export function isBlogPostLive(publishedAt: Date, now: Date): boolean {
  return publishedAt.getTime() <= now.getTime();
}

/** The cover image snapshot stored in `blog_posts.cover_image`. Same shape (and field names) as the
 * homepage's `ContentImage` (apps/admin lib/content/homepage-schemas.ts), so the storefront's
 * existing <picture> helpers take it unchanged. */
export interface BlogCoverImage {
  storageKey: string;
  altText: string;
  width: number;
  height: number;
  mobileStorageKey: string | null;
  mobileWidth: number | null;
  mobileHeight: number | null;
  sizes?: number[];
  mobileSizes?: number[];
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** An object key prefix as the upload pipeline builds it (an optional env prefix, then
 * slash-separated segments of lowercase letters, digits, `-` and `_`). The storefront joins it to
 * the public base URL, so anything else (`..`, a scheme, a leading slash, whitespace) is refused. */
const STORAGE_KEY_REGEX = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/;

function isStorageKey(value: unknown): value is string {
  return typeof value === "string" && STORAGE_KEY_REGEX.test(value);
}

/** Absent is fine (the storefront falls back to its default variant list); present must be a
 * non-empty list of positive integers, since an empty one would render an empty srcset. */
function parseSizes(value: unknown): number[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || !value.every(isPositiveInt)) return null;
  return value;
}

/** Defensive read of the JSONB column: the admin validates it with Zod on save, but a reader never
 * trusts the stored shape. Anything malformed is `null` (render the post without a cover), never a
 * throw and never a partially-typed object. The mobile crop is all-or-nothing, as in the admin. */
export function parseBlogCoverImage(value: unknown): BlogCoverImage | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!isStorageKey(raw.storageKey) || !isNonEmptyString(raw.altText) || !isPositiveInt(raw.width) || !isPositiveInt(raw.height)) {
    return null;
  }
  const mobileStorageKey = raw.mobileStorageKey ?? null;
  const mobileWidth = raw.mobileWidth ?? null;
  const mobileHeight = raw.mobileHeight ?? null;
  const noMobile = mobileStorageKey === null && mobileWidth === null && mobileHeight === null;
  const fullMobile = isStorageKey(mobileStorageKey) && isPositiveInt(mobileWidth) && isPositiveInt(mobileHeight);
  if (!noMobile && !fullMobile) return null;
  const sizes = parseSizes(raw.sizes);
  const mobileSizes = parseSizes(raw.mobileSizes);
  if (sizes === null || mobileSizes === null) return null;
  return {
    storageKey: raw.storageKey,
    altText: raw.altText.trim(),
    width: raw.width,
    height: raw.height,
    mobileStorageKey: fullMobile ? mobileStorageKey : null,
    mobileWidth: fullMobile ? mobileWidth : null,
    mobileHeight: fullMobile ? mobileHeight : null,
    ...(sizes ? { sizes } : {}),
    ...(mobileSizes ? { mobileSizes } : {}),
  };
}
