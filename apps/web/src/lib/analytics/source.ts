import type { AnalyticsSource } from "@ammari/db/schema";

// Traffic source (docs/plans/visitor-analytics.md §3.3, owner answer 5). Pure, client-safe. The
// ingest classifies every event with this; the rollup (S4) keeps only the value of a session's FIRST
// page view, so a later page view never changes the session's source.
//
// Order: utm_source, then the external referrer host (own-site referrers never reach here: the
// payload parser drops them as internal navigation), then the in-app browser marker in the UA, then
// "direct" (Langsung). "Link in bio" is not a source: it is isLinkInBioEntry below.

const UTM_ALIASES: Readonly<Record<string, AnalyticsSource>> = {
  google: "google",
  gads: "google",
  adwords: "google",
  instagram: "instagram",
  ig: "instagram",
  insta: "instagram",
  tiktok: "tiktok",
  tt: "tiktok",
  facebook: "facebook",
  fb: "facebook",
  meta: "facebook",
  whatsapp: "whatsapp",
  wa: "whatsapp",
  shopee: "shopee",
};

/** utm_source values that name the link-in-bio page rather than a platform. The /links page itself
 * sent `utm_source=linkinbio` before S3, and those links are already out in bios: ignored, so the
 * real source (referrer or in-app UA) still shows. */
const LINK_IN_BIO_UTM_SOURCES = new Set(["linkinbio", "link_in_bio", "bio", "linktree"]);

/** Host suffixes (the host itself or any subdomain of it). */
const REFERRER_SUFFIXES: readonly (readonly [string, AnalyticsSource])[] = [
  ["instagram.com", "instagram"],
  ["tiktok.com", "tiktok"],
  ["facebook.com", "facebook"],
  ["fb.com", "facebook"],
  ["fb.me", "facebook"],
  ["messenger.com", "facebook"],
  ["wa.me", "whatsapp"],
  ["whatsapp.com", "whatsapp"],
  ["l.wl.co", "whatsapp"],
];

/** `android-app://<package>/` referrers (Chrome on Android, opened from an app). */
const ANDROID_APP_PACKAGES: Readonly<Record<string, AnalyticsSource>> = {
  "com.instagram.android": "instagram",
  "com.instagram.lite": "instagram",
  "com.facebook.katana": "facebook",
  "com.facebook.lite": "facebook",
  "com.facebook.orca": "facebook",
  "com.zhiliaoapp.musically": "tiktok",
  "com.ss.android.ugc.trill": "tiktok",
  "com.zhiliaoapp.musically.go": "tiktok",
  "com.whatsapp": "whatsapp",
  "com.whatsapp.w4b": "whatsapp",
  "com.google.android.googlequicksearchbox": "google",
  "com.google.android.gm": "other",
  "com.shopee.id": "shopee",
};

/** `google.<tld>` or `<sub>.google.<tld>` with a ccTLD like co.id / com.my. */
const GOOGLE_HOST = /(?:^|\.)google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;
const SHOPEE_HOST = /(?:^|\.)shopee\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;

function fromReferrer(host: string): AnalyticsSource {
  const packageSource = ANDROID_APP_PACKAGES[host];
  if (packageSource) return packageSource;
  if (GOOGLE_HOST.test(host)) return "google";
  if (SHOPEE_HOST.test(host)) return "shopee";
  for (const [suffix, source] of REFERRER_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) return source;
  }
  return "other";
}

/** In-app browsers often strip the referrer; their UA still names the app. WhatsApp has no marker
 * (it opens links in the system browser). */
function fromUserAgent(ua: string): AnalyticsSource | null {
  if (/\bInstagram\b/.test(ua)) return "instagram";
  if (/musical_ly|BytedanceWebview|\bTikTok\b/.test(ua)) return "tiktok";
  if (/FBAN|FBAV|FB_IAB/.test(ua)) return "facebook";
  return null;
}

export function classifySource(input: { utmSource: string | null; referrerHost: string | null; ua: string }): AnalyticsSource {
  const utm = input.utmSource?.trim().toLowerCase() ?? "";
  if (utm !== "" && !LINK_IN_BIO_UTM_SOURCES.has(utm)) return UTM_ALIASES[utm] ?? "other";
  if (input.referrerHost) return fromReferrer(input.referrerHost.toLowerCase());
  return fromUserAgent(input.ua) ?? "direct";
}

export const LINK_IN_BIO_PATH = "/links";
export const LINK_IN_BIO_UTM_MEDIUM = "linkinbio";

/** The session entered through the link-in-bio page: its first page view is /links, or carries
 * utm_medium=linkinbio (the /links buttons append it from S3). Shown as e.g. "Instagram (lewat link
 * in bio)"; never changes the source. The rollup (S4) applies the same rule in SQL. */
export function isLinkInBioEntry(input: { path: string; utmMedium: string | null }): boolean {
  return input.path === LINK_IN_BIO_PATH || input.utmMedium === LINK_IN_BIO_UTM_MEDIUM;
}
