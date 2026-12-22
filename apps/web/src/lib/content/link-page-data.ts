import "server-only";
import { getPublishedLinkPageButtons } from "@ammari/db/storefront";
import { buildDefaultLinkButtons, parseStoredLinkButtons, resolveLinkPageHref, type LinkPageSocialUrls } from "@ammari/db/link-page";
import { siteOrigin } from "@/lib/site-origin";
import { getSocialUrls } from "@/lib/store-settings";

export interface LinkPageItem {
  id: string;
  label: string;
  href: string;
  external: boolean;
}

/** The visible /links buttons, in order, with final hrefs. Never published = the defaults (shop,
 * then the marketplace/social accounts from Pengaturan Toko). Stored URLs are re-validated here, so
 * a direct DB edit can never publish a `javascript:` link. */
export async function getLinkPageItems(): Promise<LinkPageItem[]> {
  const origin = siteOrigin();
  const stored = parseStoredLinkButtons(await getPublishedLinkPageButtons());
  const buttons = stored ?? buildDefaultLinkButtons(await getSocialUrls());
  return buttons
    .filter((button) => button.isVisible)
    .map((button) => ({ id: button.id, label: button.label, ...resolveLinkPageHref(button.url, origin) }));
}

export type { LinkPageSocialUrls };
