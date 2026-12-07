import { normalizeSocialProfileUrl, SOCIAL_PROFILE_PLATFORMS, type SocialProfilePlatform } from "@ammari/db/storefront-settings";

// Organization JSON-LD `sameAs` from Pengaturan Toko's "Akun resmi". Pure, no DB.

export type SocialProfileUrls = Record<SocialProfilePlatform, string | null>;

/** The linked official profiles, in platform order. Every value is re-validated here (not only at
 * save time in apps/admin), so a direct DB edit can't publish a URL on some other host. */
export function buildSameAs(urls: SocialProfileUrls): string[] {
  return SOCIAL_PROFILE_PLATFORMS.flatMap((platform) => {
    const raw = urls[platform];
    const normalized = raw ? normalizeSocialProfileUrl(platform, raw) : null;
    return normalized ? [normalized] : [];
  });
}
