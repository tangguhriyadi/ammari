// Shared, pure constants for the storefront-facing store settings (announcement bar, homepage
// meta) and the Hero-derived Open Graph image. Imported by apps/admin (validation, form counters,
// OG generation) AND apps/web (rendering, fallbacks), so the two apps can never disagree on a
// default or a limit. No DB access here, safe to import from a client component.

/** Shown when the owner never edited the bar (migration 0029 seeds this same string as the
 * column default, keep the two identical). */
export const ANNOUNCEMENT_BAR_DEFAULT_TEXT = "Gratis Ongkir Ke Seluruh Indonesia";

/** The longest text that still fits ONE line of the bar at a 360px-wide phone (the narrowest
 * common Android width) in the bar's mobile type (11px, uppercase, 0.12em tracking): measured,
 * see apps/web/e2e/announcement-bar.spec.ts. Backed by a CHECK in migration 0029. */
export const ANNOUNCEMENT_BAR_TEXT_MAX_LENGTH = 40;

/** Used for "/" when `store_settings.homepage_meta_title`/`_description` are null. */
export const HOMEPAGE_META_TITLE_DEFAULT = "Ammari | Graceful in every thread";
// Never name a city or shipping origin here (docs/design/storefront.md §2 "Hard rules"): this text
// is the homepage's search snippet and social preview. The only place a city may appear on the
// storefront is the owner's own business address (contact/legal blocks, from store settings).
export const HOMEPAGE_META_DESCRIPTION_DEFAULT =
  "Gamis syar'i Ammari. Desain syar'i yang anggun, bahan premium, dan nyaman dipakai seharian. Subsidi ongkir hingga Rp20.000.";

/** Search-result guidance shown next to the admin counters (Google truncates around here). */
export const HOMEPAGE_META_TITLE_RECOMMENDED_LENGTH = 60;
export const HOMEPAGE_META_DESCRIPTION_RECOMMENDED_LENGTH = 160;

/** Hard caps, enforced by Zod and by a CHECK in migration 0029. Generous on purpose: going past
 * the recommended length only gets truncated in search results, it is not an error. */
export const HOMEPAGE_META_TITLE_MAX_LENGTH = 80;
export const HOMEPAGE_META_DESCRIPTION_MAX_LENGTH = 200;

/** The social preview size every major platform (Facebook, WhatsApp, X, LinkedIn) renders
 * without its own crop. */
export const HERO_OG_IMAGE_WIDTH = 1200;
export const HERO_OG_IMAGE_HEIGHT = 630;

/** The object key of the Hero's generated OG JPEG, next to the Hero image's own WebP sizes
 * (`<storageKey>/<size>.webp`). One per Hero image: a new Hero image is a new storageKey, so the
 * URL changes with it and the immutable cache header (packages/storage) stays correct. */
export function buildHeroOgImageKey(heroStorageKey: string): string {
  return `${heroStorageKey}/og.jpg`;
}

// ---------- Official accounts ("Akun resmi") → Organization JSON-LD sameAs ----------

/** The platforms the owner can link, in display (and sameAs) order. */
export const SOCIAL_PROFILE_PLATFORMS = ["tiktok", "instagram", "shopee", "facebook", "youtube"] as const;
export type SocialProfilePlatform = (typeof SOCIAL_PROFILE_PLATFORMS)[number];

export const SOCIAL_PROFILE_LABELS: Record<SocialProfilePlatform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  shopee: "Shopee",
  facebook: "Facebook",
  youtube: "YouTube",
};

/** Exact hostnames accepted per platform (no wildcard subdomains: a look-alike such as
 * `tiktok.com.evil.example` or `evil-tiktok.com` must never pass). */
export const SOCIAL_PROFILE_HOSTS: Record<SocialProfilePlatform, readonly string[]> = {
  tiktok: ["tiktok.com", "www.tiktok.com"],
  instagram: ["instagram.com", "www.instagram.com"],
  shopee: ["shopee.co.id", "www.shopee.co.id"],
  facebook: ["facebook.com", "www.facebook.com"],
  youtube: ["youtube.com", "www.youtube.com"],
};

export const SOCIAL_PROFILE_URL_MAX_LENGTH = 200;

/** A profile URL as the storefront publishes it, or null when it is not one: https only, an exact
 * platform host, no credentials or port, a non-empty path (a TikTok profile starts with "/@").
 * Query and fragment (share-tracking such as `?igsh=`) are dropped, as is a trailing slash. Used by
 * the admin form (validation, so the stored value is already normalized) AND by apps/web before
 * rendering sameAs, so a direct DB edit can't publish an arbitrary URL either. */
export function normalizeSocialProfileUrl(platform: SocialProfilePlatform, raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > SOCIAL_PROFILE_URL_MAX_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!SOCIAL_PROFILE_HOSTS[platform].includes(url.hostname.toLowerCase())) return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (!path || path === "/") return null;
  if (platform === "tiktok" && !/^\/@[^/]+/.test(path)) return null;
  return `https://${url.hostname.toLowerCase()}${path}`;
}

// ---------- Share image (homepage og:image uploaded in Pengaturan Toko) ----------

/** Object key of an uploaded share image: a 1200x630 JPEG under its own random id, so replacing it
 * is a new key (the storage client's immutable cache header stays correct). */
export function buildShareImageKey(keyPrefix: string, imageId: string): string {
  return `${keyPrefix}content/share/${imageId}/og.jpg`;
}

/** What a saved `store_settings.share_image_key` must look like (any key prefix, then the fixed
 * shape above), so the settings form can only ever point at an image it uploaded itself. */
export const SHARE_IMAGE_KEY_PATTERN = /^[A-Za-z0-9_\-/]*content\/share\/[0-9a-f-]{36}\/og\.jpg$/;

/** The homepage "Video" section holds 1 to this many clips (docs/plans/hero-carousel-and-product-video.md
 * §14): the admin schema refuses more, the storefront renders no more. One value for both apps. */
export const HOME_VIDEO_MAX_VIDEOS = 3;
