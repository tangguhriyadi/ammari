import type { MetadataRoute } from "next";
import { getStorefrontSitemapData } from "@ammari/db/storefront";
import { getLiveBlogIndexOrEmpty } from "@/lib/content/blog-data";
import { buildSitemap } from "@/lib/seo/sitemap";
import { siteOrigin } from "@/lib/site-origin";

// Read per request, like robots.ts: never prerendered at `next build` (no database there, see
// app/page.tsx's own comment), and always current after an admin save. Three small indexed
// reads; crawlers fetch this rarely. A failed read is a 500, never an empty sitemap: an empty one
// would tell crawlers every product is gone.
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Live posts only: the index is filtered by publish time per request, so a scheduled post joins
  // the sitemap on its own once it is due and a draft or deleted one is never in it.
  const [data, blogPosts] = await Promise.all([getStorefrontSitemapData(), getLiveBlogIndexOrEmpty()]);
  return buildSitemap(siteOrigin(), data, blogPosts);
}
