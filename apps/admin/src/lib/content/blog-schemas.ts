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

export const BLOG_IMAGE_ALT_MAX_LENGTH = 200;
export const BLOG_IMAGE_CAPTION_MAX_LENGTH = 300;

const UUID_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Same segment rule as parseBlogCoverImage (@ammari/db/blog-rules): no `..`, scheme or slash. */
const STORAGE_KEY_REGEX = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/;
/** The widths the upload pipeline writes (lib/products/image-processing.ts IMAGE_SIZES +
 * RETINA_IMAGE_SIZES); a srcset entry for any other width would point at nothing. */
const STORED_IMAGE_WIDTHS = [400, 800, 1600, 2400, 3200];
const imageSizesSchema = z
  .array(z.number().refine((width) => STORED_IMAGE_WIDTHS.includes(width), "Ukuran foto tidak valid."))
  .min(1)
  .max(STORED_IMAGE_WIDTHS.length);
/** Generous for any photo the pipeline accepts (its input limit is 40 MP). */
const dimensionSchema = z.number().int().positive().max(20_000);

/** The cover as the editor sends it: the upload's key and size, alt text, and the optional phone
 * crop (all three mobile fields or none). Where the key may point (this post's own folder) is
 * checked by lib/content/blog.ts, which knows the post id. */
export const blogCoverImageSchema = z
  .object({
    storageKey: z.string().regex(STORAGE_KEY_REGEX, "Foto sampul tidak valid."),
    altText: z
      .string()
      .trim()
      .min(1, "Teks alternatif foto sampul wajib diisi.")
      .max(BLOG_IMAGE_ALT_MAX_LENGTH, `Teks alternatif maksimal ${BLOG_IMAGE_ALT_MAX_LENGTH} karakter.`),
    width: dimensionSchema,
    height: dimensionSchema,
    mobileStorageKey: z.string().regex(STORAGE_KEY_REGEX, "Foto versi HP tidak valid.").nullable(),
    mobileWidth: dimensionSchema.nullable(),
    mobileHeight: dimensionSchema.nullable(),
    sizes: imageSizesSchema.optional(),
    mobileSizes: imageSizesSchema.optional(),
  })
  .refine(
    (cover) => {
      const set = [cover.mobileStorageKey, cover.mobileWidth, cover.mobileHeight].filter((value) => value !== null).length;
      return set === 0 || set === 3;
    },
    { message: "Foto versi HP tidak lengkap. Unggah ulang.", path: ["mobileStorageKey"] },
  );

/** True when `storageKey` is an image of this post: `[<env prefix>/]content/blog/<postId>/<uuid>`.
 * A cover or body image of another post is refused on save, because the orphan cleanup after a
 * save deletes the images a post stops using, and must never reach another post's files. */
export function isBlogImageKeyOfPost(storageKey: string, postId: string): boolean {
  // The id is spliced into a pattern: anything but a lowercase UUID matches nothing.
  if (!new RegExp(`^${UUID_SOURCE}$`).test(postId)) return false;
  return new RegExp(`^(?:[a-z0-9_-]+/)*content/blog/${postId}/${UUID_SOURCE}$`).test(storageKey);
}

/** Every inline image key in (sanitized) body HTML, in document order, without duplicates. */
export function blogBodyImageKeys(html: string): string[] {
  const keys = new Set<string>();
  for (const match of html.matchAll(/<img\b[^>]*?\bdata-key="([^"]+)"/gi)) keys.add(match[1]!);
  return [...keys];
}

/** The storefront's rule (apps/web lib/seo/llms-txt.ts): never name the shipping origin or the
 * payment gateway. Owner answer 9 keeps it for the blog as a warning in the editor. */
const FORBIDDEN_TEXT = /dikirim\s+dari|\bbandung\b|midtrans/i;

/** Soft warnings under the editor (plan §4.2). They never block a save or a publish. */
export function blogLintWarnings(input: { title: string; excerpt: string; bodyHtml: string }): string[] {
  const warnings: string[] = [];
  // Photo alt text is published too (and read by screen readers and crawlers).
  const altText = [...input.bodyHtml.matchAll(/\balt="([^"]*)"/gi)].map((match) => match[1]).join(" ");
  const bodyText = `${input.bodyHtml.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ")} ${altText}`;
  if (FORBIDDEN_TEXT.test(`${input.title}\n${input.excerpt}\n${bodyText}`)) {
    warnings.push('Artikel menyebut kota asal pengiriman atau nama payment gateway (mis. "Bandung", "dikirim dari"). Toko online tidak pernah menyebutnya: hapus kata itu.');
  }
  const firstH2 = input.bodyHtml.search(/<h2[\s>]/i);
  const firstH3 = input.bodyHtml.search(/<h3[\s>]/i);
  if (firstH3 !== -1 && (firstH2 === -1 || firstH3 < firstH2)) {
    warnings.push("Ada subjudul (H3) sebelum judul bagian (H2). Mulai bagian dengan H2 agar struktur artikel jelas untuk Google.");
  }
  return warnings;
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
  /** null removes the cover; absent (undefined) leaves it as it is. */
  coverImage: blogCoverImageSchema.nullable().optional(),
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
