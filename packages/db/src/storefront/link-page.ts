// Shared, pure rules for the link-in-bio page /links. Imported by apps/admin (validation, the
// never-saved defaults) AND apps/web (rendering), so the two apps can never disagree on a limit, on
// what a valid URL is, or on what an unsaved page shows. No DB access here, safe in a client component.

export const LINK_PAGE_MAX_BUTTONS = 12;
export const LINK_PAGE_LABEL_MAX_LENGTH = 40;
export const LINK_PAGE_URL_MAX_LENGTH = 300;

export interface LinkPageButton {
  /** Stable per button (React key, reorder); not shown anywhere. */
  id: string;
  label: string;
  /** An absolute https URL or a site path starting with a single "/". */
  url: string;
  isVisible: boolean;
}

/** A button URL the page may link to: an https URL without credentials, or a same-site path that
 * starts with exactly one "/" (never "//" or "/\", which browsers treat as another host). No
 * whitespace or control characters. This is the ONLY gate against `javascript:` and similar. */
export function isValidLinkPageUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > LINK_PAGE_URL_MAX_LENGTH || /[\s\u0000-\u001f\u007f\\]/.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".");
}

export interface LinkPageSocialUrls {
  shopee: string | null;
  tiktok: string | null;
  instagram: string | null;
}

/** What a never-saved page shows: the shop first, then each marketplace/social account the owner
 * set in Pengaturan Toko (an empty one is skipped). Ids are fixed so the list is stable. */
export function buildDefaultLinkButtons(social: LinkPageSocialUrls): LinkPageButton[] {
  const candidates: { id: string; label: string; url: string | null }[] = [
    { id: "default-website", label: "Belanja di Website", url: "/" },
    { id: "default-shopee", label: "Shopee", url: social.shopee },
    { id: "default-tiktok", label: "TikTok Shop", url: social.tiktok },
    { id: "default-instagram", label: "Instagram", url: social.instagram },
  ];
  return candidates.flatMap((candidate) => {
    const url = candidate.url?.trim();
    return url && isValidLinkPageUrl(url) ? [{ id: candidate.id, label: candidate.label, url, isVisible: true }] : [];
  });
}

/** Reads stored buttons tolerantly (a direct DB edit or an older shape must never crash the page):
 * keeps only well-formed entries with a valid URL, at most the maximum. Null / not an array = never
 * saved (the caller then uses the defaults). */
export function parseStoredLinkButtons(stored: unknown): LinkPageButton[] | null {
  if (!Array.isArray(stored)) return null;
  const buttons: LinkPageButton[] = [];
  for (const entry of stored) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, label, url, isVisible } = entry as Record<string, unknown>;
    if (typeof id !== "string" || typeof label !== "string" || typeof url !== "string" || typeof isVisible !== "boolean") continue;
    if (!label.trim() || !isValidLinkPageUrl(url)) continue;
    buttons.push({ id, label: label.trim(), url: url.trim(), isVisible });
    if (buttons.length === LINK_PAGE_MAX_BUTTONS) break;
  }
  return buttons;
}

// Only the medium: a utm_source/utm_campaign the owner typed into a button stays as typed, and the
// visitor analytics reads utm_medium=linkinbio as the "via link in bio" flag (docs/plans/visitor-analytics.md §3.1).
export const LINK_PAGE_UTM = { utm_medium: "linkinbio" } as const;

export interface ResolvedLinkHref {
  href: string;
  /** Another site: opens in a new tab. Own-domain links stay in the same tab. */
  external: boolean;
}

/** The final href of a button. A path, or an absolute URL on the site's own host (with or without
 * "www."), is own-domain: it gets the utm_medium parameter (replacing any of the same name) and is
 * returned as a relative path so it navigates in place. Anything else is returned untouched. */
export function resolveLinkPageHref(url: string, siteOrigin: string): ResolvedLinkHref {
  const base = new URL(siteOrigin);
  const stripWww = (host: string) => host.toLowerCase().replace(/^www\./, "");
  let target: URL;
  try {
    target = new URL(url, base);
  } catch {
    return { href: url, external: true };
  }
  const own = target.origin === base.origin || (target.protocol === "https:" && stripWww(target.hostname) === stripWww(base.hostname));
  if (!own) return { href: url, external: true };
  for (const [name, value] of Object.entries(LINK_PAGE_UTM)) target.searchParams.set(name, value);
  return { href: `${target.pathname}${target.search}${target.hash}`, external: false };
}
