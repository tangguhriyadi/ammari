import { z } from "zod";
import { WHY_AMMARI_ICON_KEYS } from "@ammari/db/why-ammari";
import { HOME_VIDEO_MAX_VIDEOS } from "@ammari/db/storefront-settings";

// ---------- Homepage content Zod schemas (docs/plans/storefront-cms.md, session 4) ----------
//
// Each section's `draft_content`/`published_content` JSONB is validated by exactly ONE of these
// schemas at save time — never trusted as-is from the client, same posture `products/actions.ts`
// already has for `highlights`. A tile/linked-product reference's EXISTENCE and
// "is it actually published on the storefront" are NOT checked here (Zod only checks shape) —
// that's `validateProductRef`/`validateNoDuplicateTiles` in homepage.ts, run against the DB
// inside the same transaction as the save.
//
// `image` was `z.null()` through session 4 (hero/feature-block image upload is session 5,
// docs/plans/storefront-cms.md's own session split) — now a real `contentImageSchema.nullable()`
// (null = no image staged yet / removed). Keeping the field in the shape the whole time (rather
// than omitting it until now) meant this session only had to loosen the schema, never migrate
// already-published JSONB that lacked the key.

/** One uploaded content image (hero/feature-block) — a plain JSONB snapshot embedded directly in
 * a section's `*_content`, not a row in any table (same "no independent identity" reasoning
 * docs/plans/storefront-cms.md gives for homepage tiles/points). `altText` is required here —
 * unlike `product_images.alt_text` (nullable, enforced only at publish time), nothing
 * pre-existing needs this field to stay nullable, so it's just required outright. `mobile*`
 * fields are the OPTIONAL separate phone image: the hero's mobile crop, and the feature block's
 * "Foto versi HP" (docs/plans/hero-carousel-and-product-video.md Part D); the `.refine` below
 * keeps them all-or-nothing so a partial crop (e.g. a storage key with no matching width/height)
 * can never be saved. */
export const contentImageSchema = z
  .object({
    storageKey: z.string().min(1),
    altText: z.string().trim().min(1, "Teks alternatif wajib diisi.").max(200, "Teks alternatif maksimal 200 karakter."),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    mobileStorageKey: z.string().min(1).nullable(),
    mobileWidth: z.number().int().positive().nullable(),
    mobileHeight: z.number().int().positive().nullable(),
    // Widths that exist in storage for each crop (long-edge caps). Optional: images uploaded before
    // retina variants existed have none, and the storefront treats absent as 400/800/1600.
    sizes: z.array(z.number().int().positive()).optional(),
    mobileSizes: z.array(z.number().int().positive()).optional(),
  })
  .refine(
    (image) =>
      (image.mobileStorageKey === null && image.mobileWidth === null && image.mobileHeight === null) ||
      (image.mobileStorageKey !== null && image.mobileWidth !== null && image.mobileHeight !== null),
    { message: "Crop mobile tidak lengkap. Unggah ulang atau hapus crop mobile." },
  );
export type ContentImage = z.infer<typeof contentImageSchema>;

export const homepageProductRefSchema = z.object({
  productId: z.string().uuid("Produk tidak valid."),
  fabricColorId: z.string().uuid("Warna tidak valid.").nullable(),
});
export type HomepageProductRef = z.infer<typeof homepageProductRefSchema>;

const ctaTargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("anchor") }),
  z.object({
    type: z.literal("product"),
    productId: z.string().uuid("Produk tidak valid."),
    fabricColorId: z.string().uuid("Warna tidak valid.").nullable(),
  }),
]);
export type HomepageCtaTarget = z.infer<typeof ctaTargetSchema>;

/** The single-hero shape every hero had before the carousel (migration 0079). Still the shape of
 * the legacy top-level keys that `buildLegacyHeroMirror` writes next to `slides` on every save, so
 * the previous release (rollback), the OG image generator and old tests keep working. */
export const legacyHeroContentSchema = z.object({
  eyebrow: z.string().trim().max(60, "Eyebrow maksimal 60 karakter."),
  // Literal "\n" line breaks are kept as-authored (docs/plans/storefront-cms.md) — the textarea
  // itself is where the admin types them, this schema just doesn't strip them.
  headline: z.string().trim().min(1, "Headline wajib diisi.").max(200, "Headline maksimal 200 karakter."),
  ctaLabel: z.string().trim().min(1, "Label tombol wajib diisi.").max(40, "Label tombol maksimal 40 karakter."),
  ctaTarget: ctaTargetSchema,
  image: contentImageSchema.nullable(),
});
export type LegacyHeroContent = z.infer<typeof legacyHeroContentSchema>;

// ---------- Hero carousel slides (docs/plans/hero-carousel-and-product-video.md §2.1) ----------

export const HERO_MAX_SLIDES = 6;
export const HERO_TEXT_TONES = ["light", "dark"] as const;
/** Colour of a slide's eyebrow and headline only: "default" keeps what the tone gives. */
export const HERO_TEXT_COLORS = ["default", "black", "white"] as const;
export const HERO_TEXT_POSITIONS = ["left", "center", "right"] as const;

/** A storefront path the button may link to: same-site only. Starts with exactly one "/", no
 * scheme, no backslash (browsers treat "/\\evil.com" as protocol-relative), no whitespace or
 * control characters. Query and fragment allowed. */
export const internalPathSchema = z
  .string()
  .trim()
  .max(200, "Tautan maksimal 200 karakter.")
  .refine((path) => /^\/(?![\/\\])[A-Za-z0-9\-._~!$&'()*+,;=:@%/?#]*$/.test(path), "Tautan harus halaman di situs ini, diawali \"/\" (mis. /products/cyra).");

const slideCtaTargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("anchor") }),
  z.object({
    type: z.literal("product"),
    productId: z.string().uuid("Produk tidak valid."),
    fabricColorId: z.string().uuid("Warna tidak valid.").nullable(),
  }),
  z.object({ type: z.literal("path"), path: internalPathSchema }),
]);
export type HeroSlideCtaTarget = z.infer<typeof slideCtaTargetSchema>;

export const heroSlideMediaSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), image: contentImageSchema }),
  z.object({
    kind: z.literal("video"),
    videoId: z.string().uuid("Video tidak valid."),
    altText: z.string().trim().min(1, "Deskripsi video wajib diisi.").max(200, "Deskripsi video maksimal 200 karakter."),
  }),
]);
export type HeroSlideMedia = z.infer<typeof heroSlideMediaSchema>;

export const heroSlideSchema = z.object({
  id: z.string().uuid(),
  isActive: z.boolean(),
  /** Null = text on the plain surface background (what a hero without an image always showed). */
  media: heroSlideMediaSchema.nullable(),
  eyebrow: z.string().trim().max(60, "Eyebrow maksimal 60 karakter."),
  /** Optional on every slide: the storefront falls back to a hidden h1 when the first one has none. */
  title: z.string().trim().max(120, "Judul slide maksimal 120 karakter."),
  subtitle: z.string().trim().max(200, "Subjudul maksimal 200 karakter."),
  /** Empty = no button. */
  ctaLabel: z.string().trim().max(40, "Label tombol maksimal 40 karakter."),
  ctaTarget: slideCtaTargetSchema,
  textTone: z.enum(HERO_TEXT_TONES),
  /** Optional in stored JSON (older slides have none): absent = "default" (no migration). */
  textColor: z.enum(HERO_TEXT_COLORS).optional(),
  textPosition: z.enum(HERO_TEXT_POSITIONS),
});
export type HeroSlide = z.infer<typeof heroSlideSchema>;

/** What the hero editor saves. The stored JSON is this plus the legacy mirror keys. */
export const heroContentSchema = z.object({
  slides: z
    .array(heroSlideSchema)
    .min(1, "Minimal 1 slide.")
    .max(HERO_MAX_SLIDES, `Maksimal ${HERO_MAX_SLIDES} slide.`)
    .refine((slides) => slides.some((slide) => slide.isActive), "Minimal 1 slide harus aktif.")
    .refine((slides) => new Set(slides.map((slide) => slide.id)).size === slides.length, "Slide ganda. Muat ulang halaman.")
});
export type HeroContent = z.infer<typeof heroContentSchema>;

/** The legacy single-hero keys, mirrored from the first active slide (expand/contract: the
 * previous release reads only these). A `path` target has no legacy equivalent and becomes the
 * page anchor; a video or media-less slide mirrors `image: null`. */
export function buildLegacyHeroMirror(slides: readonly HeroSlide[]): LegacyHeroContent {
  const first = slides.find((slide) => slide.isActive) ?? slides[0]!;
  return {
    eyebrow: first.eyebrow,
    headline: first.title,
    ctaLabel: first.ctaLabel,
    ctaTarget: first.ctaTarget.type === "path" ? { type: "anchor" } : first.ctaTarget,
    image: first.media?.kind === "image" ? first.media.image : null,
  };
}

/** A hero saved before the carousel (or one the migration left slide-less: no image) as one slide.
 * `id` is supplied by the caller (a fresh uuid). */
export function heroSlideFromLegacy(legacy: LegacyHeroContent, id: string): HeroSlide {
  return {
    id,
    isActive: true,
    media: legacy.image ? { kind: "image", image: legacy.image } : null,
    eyebrow: legacy.eyebrow,
    title: legacy.headline,
    subtitle: "",
    ctaLabel: legacy.ctaLabel,
    ctaTarget: legacy.ctaTarget,
    textTone: "dark",
    textPosition: "left",
  };
}

/** Every video id the hero content references (cleanup keeps these). Tolerant of any shape. */
export function heroVideoIds(content: unknown): string[] {
  const slides = (content as { slides?: unknown } | null)?.slides;
  if (!Array.isArray(slides)) return [];
  return slides.flatMap((slide) => {
    const media = (slide as { media?: { kind?: unknown; videoId?: unknown } } | null)?.media;
    return media?.kind === "video" && typeof media.videoId === "string" ? [media.videoId] : [];
  });
}

// ---------- Homepage "Video" section (docs/plans/hero-carousel-and-product-video.md §14) ----------

export { HOME_VIDEO_MAX_VIDEOS };

/** One clip of the section. `videoId` is a `media_videos` row of owner kind `home_video`;
 * `description` is the accessible name and the VideoObject name/description; `linkedProductId`
 * (optional) wraps the clip in a link to that product page. */
export const homeVideoItemSchema = z.object({
  videoId: z.string().uuid("Video tidak valid."),
  description: z.string().trim().min(1, "Deskripsi video wajib diisi.").max(200, "Deskripsi video maksimal 200 karakter."),
  linkedProductId: z.string().uuid("Produk tidak valid.").nullable(),
});
export type HomeVideoItem = z.infer<typeof homeVideoItemSchema>;

export const homeVideoContentSchema = z.object({
  /** Optional: an empty title renders no heading (the section is then labelled "Video"). */
  title: z.string().trim().max(100, "Judul maksimal 100 karakter."),
  subtitle: z.string().trim().max(200, "Subjudul maksimal 200 karakter."),
  videos: z
    .array(homeVideoItemSchema)
    .min(1, "Minimal 1 video.")
    .max(HOME_VIDEO_MAX_VIDEOS, `Maksimal ${HOME_VIDEO_MAX_VIDEOS} video.`)
    .refine((videos) => new Set(videos.map((video) => video.videoId)).size === videos.length, "Video yang sama dipakai dua kali."),
});
export type HomeVideoContent = z.infer<typeof homeVideoContentSchema>;

/** Every video id the section content references (cleanup keeps these). Tolerant of any shape. */
export function homeVideoIds(content: unknown): string[] {
  const videos = (content as { videos?: unknown } | null)?.videos;
  if (!Array.isArray(videos)) return [];
  return videos.flatMap((video) => {
    const id = (video as { videoId?: unknown } | null)?.videoId;
    return typeof id === "string" ? [id] : [];
  });
}

/** Publishing is refused while a video of the (visible) section is not ready: the storefront
 * would otherwise go live with a hole where a clip should be. Pure, for the unit tests; the
 * publish transaction feeds it the statuses it read. */
export function homeVideoPublishBlocker(
  section: { isVisible: boolean; content: unknown },
  statusById: ReadonlyMap<string, string>,
): string | null {
  if (!section.isVisible) return null;
  const ids = homeVideoIds(section.content);
  const notReady = ids.findIndex((id) => statusById.get(id) !== "ready");
  if (notReady === -1) return null;
  return `Video ${notReady + 1} di bagian Video belum siap. Tunggu sampai statusnya "Siap" sebelum menerbitkan.`;
}

export const productGridContentSchema = z.object({
  title: z.string().trim().min(1, "Judul wajib diisi.").max(100, "Judul maksimal 100 karakter."),
  tiles: z
    .array(homepageProductRefSchema)
    .refine(
      (tiles) => new Set(tiles.map((tile) => `${tile.productId}:${tile.fabricColorId ?? ""}`)).size === tiles.length,
      "Produk dan warna yang sama tidak boleh dipakai dua kali di grid.",
    ),
});
export type ProductGridContent = z.infer<typeof productGridContentSchema>;

export const featureBlockContentSchema = z.object({
  title: z.string().trim().min(1, "Judul wajib diisi.").max(100, "Judul maksimal 100 karakter."),
  subtitle: z.string().trim().min(1, "Subjudul wajib diisi.").max(200, "Subjudul maksimal 200 karakter."),
  ctaLabel: z.string().trim().min(1, "Label tombol wajib diisi.").max(40, "Label tombol maksimal 40 karakter."),
  linkedProduct: homepageProductRefSchema,
  image: contentImageSchema.nullable(),
});
export type FeatureBlockContent = z.infer<typeof featureBlockContentSchema>;

export const whyAmmariPointSchema = z.object({
  icon: z.enum(WHY_AMMARI_ICON_KEYS),
  title: z.string().trim().min(1, "Judul poin wajib diisi.").max(60, "Judul poin maksimal 60 karakter."),
  text: z.string().trim().min(1, "Teks poin wajib diisi.").max(160, "Teks poin maksimal 160 karakter."),
});
export type WhyAmmariPoint = z.infer<typeof whyAmmariPointSchema>;

export const whyAmmariContentSchema = z.object({
  eyebrow: z.string().trim().max(60, "Eyebrow maksimal 60 karakter."),
  heading: z.string().trim().min(1, "Judul wajib diisi.").max(100, "Judul maksimal 100 karakter."),
  points: z.array(whyAmmariPointSchema).max(4, "Maksimal 4 poin."),
});
export type WhyAmmariContent = z.infer<typeof whyAmmariContentSchema>;

/** Every homepage section's draft save action also carries its own `isVisible` flag — a column
 * on `storefront_homepage_sections`, not part of the JSONB content, so it's validated separately
 * from (and alongside) whichever schema above matches the section being saved. */
export const homepageSectionVisibilitySchema = z.object({ isVisible: z.boolean() });
