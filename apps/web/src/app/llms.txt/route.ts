import { sanitizeInfoPageHtml, sanitizeStorefrontDescriptionHtml } from "@ammari/content-sanitize";
import { getStorefrontSitemapData } from "@ammari/db/storefront";
import type { InfoPageSlug } from "@ammari/db/schema";
import { getLiveBlogIndexOrEmpty } from "@/lib/content/blog-data";
import { getCachedPublishedHomepageContent } from "@/lib/content/homepage-data";
import { buildHomepageView } from "@/lib/content/homepage-view";
import { getCachedPublishedFaqItems } from "@/lib/content/extra-pages-data";
import { getCachedPublishedInfoPage } from "@/lib/content/info-page-data";
import { getCachedStorefrontProduct } from "@/lib/content/product-data";
import { buildProductView } from "@/lib/content/product-view";
import { resolveStorefrontPrice, toStorefrontPrice } from "@/lib/content/storefront-price";
import { buildLlmsTxt, type LlmsTxtInfoPage, type LlmsTxtProduct } from "@/lib/seo/llms-txt";
import { siteOrigin } from "@/lib/site-origin";
import { getStoreContact, getWhatsappNumber } from "@/lib/store-settings";

// Same freshness model as sitemap.xml (app/sitemap.ts): rendered per request, never prerendered
// at `next build` (no database there), and built from the same tag-revalidated caches the pages
// use, so a product or content save shows up on the next request without a deploy. A failed read
// is a 500, never a half-empty file.
export const dynamic = "force-dynamic";

const SHOPPING_PAGES: readonly { slug: InfoPageSlug; title: string }[] = [
  { slug: "how-to-order", title: "Cara pemesanan" },
  { slug: "shipping", title: "Pengiriman" },
  { slug: "returns-exchange", title: "Pengembalian & penukaran" },
];

const POLICY_PAGES = [
  { path: "/privacy-policy", title: "Kebijakan privasi" },
  { path: "/terms-of-service", title: "Syarat & ketentuan" },
] as const;

async function loadProduct(slug: string, origin: string, now: Date): Promise<LlmsTxtProduct | null> {
  const product = await getCachedStorefrontProduct(slug);
  if (!product) return null;
  const price = resolveStorefrontPrice(product.pricing, now);
  const view = buildProductView(product, toStorefrontPrice(price));
  const sizes = view.sizeOptionsByColor
    ? [...new Set(view.colors.flatMap((color) => (view.sizeOptionsByColor?.[color.id] ?? []).map((option) => option.size)))]
    : [];
  const colorAvailable = (colorId: string): boolean =>
    view.sizeOptionsByColor
      ? (view.sizeOptionsByColor[colorId] ?? []).some((option) => option.available)
      : (view.allsizeAvailableByColor?.[colorId] ?? false);
  return {
    name: product.name,
    url: `${origin}/products/${encodeURIComponent(product.slug)}`,
    price: price.unitPrice,
    listPrice: price.discounted ? price.listPrice : null,
    colors: view.colors.map((color) => ({ name: color.name, available: colorAvailable(color.id) })),
    sizes,
    soldOut: view.soldOut,
    highlights: view.highlights.map((highlight) => highlight.label),
    descriptionHtml: product.storefrontDescription ? sanitizeStorefrontDescriptionHtml(product.storefrontDescription) : null,
  };
}

export async function GET(): Promise<Response> {
  const origin = siteOrigin();
  const now = new Date();
  const [sitemapData, homepage, shoppingPages, aboutPublished, faqItems, whatsappNumber, contact, blogIndex] = await Promise.all([
    getStorefrontSitemapData(),
    getCachedPublishedHomepageContent(),
    Promise.all(
      SHOPPING_PAGES.map(async (page): Promise<LlmsTxtInfoPage> => {
        const published = await getCachedPublishedInfoPage(page.slug);
        return { path: `/${page.slug}`, title: page.title, bodyHtml: published ? sanitizeInfoPageHtml(published.body) : null };
      }),
    ),
    getCachedPublishedInfoPage("about"),
    getCachedPublishedFaqItems(),
    getWhatsappNumber(),
    getStoreContact(),
    getLiveBlogIndexOrEmpty(),
  ]);
  const products = (await Promise.all(sitemapData.products.map((product) => loadProduct(product.slug, origin, now)))).filter(
    (product): product is LlmsTxtProduct => product !== null,
  );

  const body = buildLlmsTxt({
    origin,
    products,
    reasons: buildHomepageView(homepage).whyAmmari?.points.map((point) => ({ title: point.title, text: point.text })) ?? [],
    shoppingPages,
    aboutPage: aboutPublished ? { path: "/about", title: "Tentang Ammari", bodyHtml: sanitizeInfoPageHtml(aboutPublished.body).replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, "") } : null,
    blogPosts: blogIndex.map((post) => ({ title: post.title, url: `${origin}/blog/${post.slug}`, excerpt: post.excerpt })),
    faq: faqItems ?? [],
    policyPages: POLICY_PAGES,
    whatsappNumber,
    supportEmail: contact.supportEmail,
  });
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
