import "server-only";
import { cache } from "react";
import { parseStoredFaqItems, type FaqItem } from "@ammari/db/faq";
import { getPublishedAboutFaqSlugs } from "@ammari/db/storefront";
import { getCachedPublishedInfoPage } from "./info-page-data";

// "Tentang Ammari" (/about) and "FAQ" (/faq): info pages that answer 404 until they are published
// (the five older ones show a "sedang disiapkan" stub instead).

/** Which of the two are live, for the footer. Read on every page's layout, so a failed read hides
 * the two links rather than breaking the page (same posture as lib/store-settings.ts). */
export const getPublishedExtraPages = cache(async (): Promise<("about" | "faq")[]> => {
  try {
    return await getPublishedAboutFaqSlugs();
  } catch (error) {
    console.error("extra-pages: failed to read the published about/faq pages — footer links hidden", error);
    return [];
  }
});

/** The published FAQ list, or null when the page is not live (never published, or nothing valid in
 * it): the route then answers 404. */
export const getCachedPublishedFaqItems = cache(async (): Promise<FaqItem[] | null> => {
  const page = await getCachedPublishedInfoPage("faq");
  if (!page) return null;
  const items = parseStoredFaqItems(page.body);
  return items.length > 0 ? items : null;
});
