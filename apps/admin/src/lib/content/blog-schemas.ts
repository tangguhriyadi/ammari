import { z } from "zod";
import {
  BLOG_EXCERPT_MAX_LENGTH,
  BLOG_MAX_LINKED_PRODUCTS,
  BLOG_SEO_DESCRIPTION_MAX_LENGTH,
  BLOG_SEO_TITLE_MAX_LENGTH,
  BLOG_SLUG_MAX_LENGTH,
  BLOG_SLUG_MIN_LENGTH,
  BLOG_TITLE_MAX_LENGTH,
  isBlogPostLive,
  isValidBlogSlug,
  type BlogPostStatus,
} from "@ammari/db/blog-rules";

// Blog editor input (docs/plans/blog.md §5). Pure and client-safe: the editor uses the slugify,
// counters and status helpers, the server actions use the schemas. Nothing here sanitizes: the
// body is sanitized by sanitizeBlogPostHtml in lib/content/blog.ts, on every write, server-side.

/** "Tips Memilih Gamis Syar'i untuk Busui!" -> "tips-memilih-gamis-syari-untuk-busui". Diacritics
 * are folded (é -> e), apostrophes vanish rather than splitting a word ("syar'i" -> "syari"),
 * every other run of non-alphanumerics becomes one hyphen, and the result is cut at a word
 * boundary to the slug length cap. May return "" or a too-short slug (a title of only symbols):
 * the caller shows the slug error then. */
export function slugifyBlogTitle(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (base.length <= BLOG_SLUG_MAX_LENGTH) return base;
  const cut = base.slice(0, BLOG_SLUG_MAX_LENGTH + 1);
  const lastHyphen = cut.lastIndexOf("-");
  return (lastHyphen >= BLOG_SLUG_MIN_LENGTH ? cut.slice(0, lastHyphen) : cut.slice(0, BLOG_SLUG_MAX_LENGTH)).replace(/-+$/g, "");
}

export const BLOG_SLUG_ERROR = `Slug hanya boleh huruf kecil, angka, dan tanda hubung (${BLOG_SLUG_MIN_LENGTH}–${BLOG_SLUG_MAX_LENGTH} karakter), tanpa tanda hubung di awal/akhir.`;

export const blogSlugSchema = z.string().trim().refine(isValidBlogSlug, BLOG_SLUG_ERROR);

/** "" (an emptied optional field) is stored as null, so the storefront falls back to the default. */
function optionalText(max: number, tooLong: string) {
  return z
    .string()
    .trim()
    .max(max, tooLong)
    .transform((value) => (value === "" ? null : value));
}

/** The text fields the editor sends on every save and publish. */
export const blogPostFieldsSchema = z.object({
  title: z.string().trim().min(1, "Judul wajib diisi.").max(BLOG_TITLE_MAX_LENGTH, `Judul maksimal ${BLOG_TITLE_MAX_LENGTH} karakter.`),
  slug: blogSlugSchema,
  excerpt: z.string().trim().max(BLOG_EXCERPT_MAX_LENGTH, `Ringkasan maksimal ${BLOG_EXCERPT_MAX_LENGTH} karakter.`),
  /** Raw TipTap HTML, UNSANITIZED: sanitizing (and the length cap) is lib/content/blog.ts's job. */
  bodyHtml: z.string(),
  seoTitle: optionalText(BLOG_SEO_TITLE_MAX_LENGTH, `Judul SEO maksimal ${BLOG_SEO_TITLE_MAX_LENGTH} karakter.`),
  seoDescription: optionalText(BLOG_SEO_DESCRIPTION_MAX_LENGTH, `Deskripsi SEO maksimal ${BLOG_SEO_DESCRIPTION_MAX_LENGTH} karakter.`),
  productIds: z
    .array(z.uuid("Produk tidak valid."))
    .max(BLOG_MAX_LINKED_PRODUCTS, `Maksimal ${BLOG_MAX_LINKED_PRODUCTS} produk per artikel.`)
    .refine((ids) => new Set(ids).size === ids.length, "Produk yang sama dipilih lebih dari sekali."),
});
export type BlogPostFieldsInput = z.input<typeof blogPostFieldsSchema>;
export type BlogPostFields = z.output<typeof blogPostFieldsSchema>;

/** Optimistic-concurrency token sent back with every write (docs/plans/blog.md §5.4). */
export const blogRevisionSchema = z.number().int().min(1).max(2_147_483_647);

/** `<input type="datetime-local">` in WIB, or "" for "now" (publish) / "unchanged" (save). */
export const blogPublishAtSchema = z.string().trim().max(32);

/** The status the list and editor show. "Terjadwal" is derived, never stored (plan §3.1). */
export type BlogDisplayStatus = "draft" | "scheduled" | "published";

export function blogDisplayStatus(status: BlogPostStatus, publishedAt: Date | null, now: Date): BlogDisplayStatus {
  if (status === "draft" || publishedAt === null) return "draft";
  return isBlogPostLive(publishedAt, now) ? "published" : "scheduled";
}

export const BLOG_DISPLAY_STATUS_LABELS: Record<BlogDisplayStatus, string> = {
  draft: "Draf",
  scheduled: "Terjadwal",
  published: "Terbit",
};

/** True when sanitized body HTML has real text left: tags, `&nbsp;` and whitespace do not count,
 * so an emptied editor's "<p></p>" (which passes the DB backstop's btrim) cannot be published.
 * Images alone do not count either: an article needs words. */
export function hasBlogBodyText(html: string): boolean {
  return (
    html
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;|&#160;|&#xa0;/gi, "")
      .replace(/[\s ​﻿]/g, "").length > 0
  );
}

/** Google's result snippet cuts the title around 60 characters and the description around 155. */
export const GOOGLE_PREVIEW_TITLE_LENGTH = 60;
export const GOOGLE_PREVIEW_DESCRIPTION_LENGTH = 155;

export function truncateForPreview(text: string, max: number): string {
  const value = text.trim().replace(/\s+/g, " ");
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()} …`;
}
