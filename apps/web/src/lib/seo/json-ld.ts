// schema.org JSON-LD builders (docs/plans/seo.md §2). Pure: the pages pass resolved data in
// (price for this request, absolute URLs), so every shape is unit-testable without a DB.

import { largestMp4 } from "@/lib/video/video-sources";

export const SITE_NAME = "Ammari";

/** Used when Pengaturan Toko has no email / WhatsApp number (owner-provided, 2026-10-27). */
export const ORGANIZATION_FALLBACK_EMAIL = "ammariofc@gmail.com";
export const ORGANIZATION_FALLBACK_WHATSAPP = "6288808541442";

export const ORGANIZATION_LOGO_PATH = "/logos/ammari-mark-512.png";

type JsonLd = Record<string, unknown>;

/** Safe inside `<script type="application/ld+json">`: `JSON.stringify` alone leaves `</script>`
 * (or `<!--`) in a product name able to close the tag, so `<`, `>` and `&` are escaped as JSON
 * unicode escapes (still the same JSON value), plus U+2028/U+2029 for old parsers. */
export function serializeJsonLd(data: JsonLd | JsonLd[]): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Matches /returns-exchange: an exchange or return asked for within 1 day of delivery, for a
 * defect, a wrong item, or a size exchange. */
export const RETURN_WINDOW_DAYS = 1;
export const RETURNS_PAGE_PATH = "/returns-exchange";

export interface ProductVariantJsonLdInput {
  sku: string;
  colorId: string;
  colorName: string;
  /** null for an all-size product ("All Size" is not a size Google can match on). */
  size: string | null;
  /** Absolute: the colour's first photo, else the product's primary image. */
  image: string;
  /** From real sellable stock (StorefrontVariant.available). */
  available: boolean;
}

export interface ProductJsonLdInput {
  origin: string;
  /** Stable group id (the product slug). */
  productGroupId: string;
  name: string;
  /** Plain text, may be empty (then omitted). */
  description: string;
  /** Canonical, absolute (no `?color=`). */
  url: string;
  /** Absolute; at least one (the placeholder when the product has no photo). */
  images: readonly string[];
  /** Whole rupiah charged right now (product discount included); the storefront prices per
   * product, never per variant. */
  price: number;
  /** YYYY-MM-DD, only while a discount with an end is active. */
  priceValidUntil: string | undefined;
  variants: readonly ProductVariantJsonLdInput[];
}

export function buildMerchantReturnPolicyJsonLd(origin: string): JsonLd {
  return {
    "@type": "MerchantReturnPolicy",
    applicableCountry: "ID",
    returnPolicyCountry: "ID",
    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
    merchantReturnDays: RETURN_WINDOW_DAYS,
    returnMethod: "https://schema.org/ReturnByMail",
    merchantReturnLink: `${origin}${RETURNS_PAGE_PATH}`,
  };
}

/** Ships across Indonesia. No rate or transit time: ongkir is quoted per address at checkout. */
export function buildShippingDetailsJsonLd(): JsonLd {
  return {
    "@type": "OfferShippingDetails",
    shippingDestination: { "@type": "DefinedRegion", addressCountry: "ID" },
  };
}

/** Google merchant listing shape: one ProductGroup, one Product per colour/size variant, each with
 * its own Offer (price in IDR, availability from real stock, new condition, return policy and
 * shipping destination). Variant URLs preselect the colour (`?color=`); the group URL stays the
 * canonical one. */
export function buildProductJsonLd(input: ProductJsonLdInput): JsonLd {
  const hasSizes = input.variants.some((variant) => variant.size !== null);
  const returnPolicy = buildMerchantReturnPolicyJsonLd(input.origin);
  const shippingDetails = buildShippingDetailsJsonLd();
  return {
    "@context": "https://schema.org",
    "@type": "ProductGroup",
    "@id": `${input.url}#product`,
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    url: input.url,
    image: [...input.images],
    brand: { "@type": "Brand", name: SITE_NAME },
    productGroupID: input.productGroupId,
    variesBy: hasSizes ? ["https://schema.org/color", "https://schema.org/size"] : ["https://schema.org/color"],
    hasVariant: input.variants.map((variant) => {
      const variantUrl = `${input.url}?color=${encodeURIComponent(variant.colorId)}`;
      return {
        "@type": "Product",
        sku: variant.sku,
        name: `${input.name} - ${variant.colorName}${variant.size ? ` / ${variant.size}` : ""}`,
        color: variant.colorName,
        ...(variant.size ? { size: variant.size } : {}),
        image: variant.image,
        brand: { "@type": "Brand", name: SITE_NAME },
        offers: {
          "@type": "Offer",
          url: variantUrl,
          priceCurrency: "IDR",
          price: input.price,
          ...(input.priceValidUntil ? { priceValidUntil: input.priceValidUntil } : {}),
          availability: variant.available ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
          itemCondition: "https://schema.org/NewCondition",
          seller: { "@type": "Organization", name: SITE_NAME },
          hasMerchantReturnPolicy: returnPolicy,
          shippingDetails,
        },
      };
    }),
  };
}

export interface OrganizationJsonLdInput {
  origin: string;
  /** From store settings; null falls back to the owner-provided contact. */
  supportEmail: string | null;
  /** wa.me format (digits, country code, no "+"); null falls back likewise. */
  whatsappNumber: string | null;
  /** Official profile URLs (Pengaturan Toko "Akun resmi", validated by lib/seo/same-as.ts). */
  sameAs?: readonly string[];
}

export function buildOrganizationJsonLd(input: OrganizationJsonLdInput): JsonLd {
  const email = input.supportEmail?.trim() || ORGANIZATION_FALLBACK_EMAIL;
  // Digits first, then the fallback, so a value with no digits never yields "+". A local "08..."
  // number becomes "628..." (wa.me and E.164 both need the country code).
  const digits = (input.whatsappNumber ?? "").replace(/\D/g, "").replace(/^0/, "62");
  const whatsappDigits = digits || ORGANIZATION_FALLBACK_WHATSAPP;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${input.origin}/#organization`,
    name: SITE_NAME,
    url: `${input.origin}/`,
    logo: `${input.origin}${ORGANIZATION_LOGO_PATH}`,
    email,
    contactPoint: [
      {
        "@type": "ContactPoint",
        contactType: "customer service",
        email,
        telephone: `+${whatsappDigits}`,
        url: `https://wa.me/${whatsappDigits}`,
        areaServed: "ID",
        availableLanguage: ["id"],
      },
    ],
    ...(input.sameAs && input.sameAs.length > 0 ? { sameAs: [...input.sameAs] } : {}),
  };
}

export function buildWebSiteJsonLd(params: { origin: string; description: string }): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${params.origin}/#website`,
    name: SITE_NAME,
    url: `${params.origin}/`,
    description: params.description,
    inLanguage: "id-ID",
    publisher: { "@id": `${params.origin}/#organization` },
  };
}

/** `items` in order from the homepage; each `url` absolute. */
export function buildBreadcrumbJsonLd(items: readonly { name: string; url: string }[]): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({ "@type": "ListItem", position: index + 1, name: item.name, item: item.url })),
  };
}

export const HOME_BREADCRUMB_NAME = "Beranda";

/** /about: an AboutPage whose subject is the Organization the homepage describes (same `@id`). */
export function buildAboutPageJsonLd(params: { origin: string; name: string; description: string; datePublished?: Date | null }): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    "@id": `${params.origin}/about#webpage`,
    url: `${params.origin}/about`,
    name: params.name,
    description: params.description,
    inLanguage: "id-ID",
    isPartOf: { "@id": `${params.origin}/#website` },
    about: { "@id": `${params.origin}/#organization` },
    publisher: { "@id": `${params.origin}/#organization` },
    ...(params.datePublished ? { datePublished: params.datePublished.toISOString() } : {}),
  };
}

/** /faq: a FAQPage with every Q&A the page shows. `answer` is the same plain text the accordion
 * renders (line breaks kept), so the markup never claims more than the visitor can read. */
export function buildFaqPageJsonLd(params: { origin: string; name: string; items: readonly { question: string; answer: string }[] }): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${params.origin}/faq#webpage`,
    url: `${params.origin}/faq`,
    name: params.name,
    inLanguage: "id-ID",
    isPartOf: { "@id": `${params.origin}/#website` },
    publisher: { "@id": `${params.origin}/#organization` },
    mainEntity: params.items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}

/** ISO 8601 duration for a video length ("PT1M5S", "PT9S"), whole seconds (at least 1). */
export function isoDuration(durationMs: number): string {
  const total = Math.max(1, Math.round(durationMs / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `PT${minutes > 0 ? `${minutes}M` : ""}${seconds > 0 || minutes === 0 ? `${seconds}S` : ""}`;
}

export interface VideoObjectJsonLdInput {
  name: string;
  description: string;
  /** Absolute JPEG poster URL. */
  thumbnailUrl: string;
  /** Absolute URL of a playable file (the largest MP4). */
  contentUrl: string;
  /** ISO 8601 date-time. */
  uploadDate: string;
  durationMs: number;
}

/** The homepage "Video" section's clips as VideoObjects (docs/plans/hero-carousel-and-product-video.md
 * §14): name and description from the clip's "Deskripsi video", thumbnail = the JPEG poster,
 * contentUrl = the largest MP4 (1080). A clip without an MP4 rendition is left out. */
export function buildHomeVideoObjectsJsonLd(
  videos: readonly {
    id: string;
    description: string;
    storageKey: string;
    posterStorageKey: string;
    renditions: readonly { file: string; mime: string; width: number; height: number }[];
    durationMs: number;
    uploadedAt: string;
  }[],
  base: string,
): { id: string; data: JsonLd }[] {
  return videos.flatMap((video) => {
    const mp4 = largestMp4(video.renditions);
    if (!mp4) return [];
    return [
      {
        id: video.id,
        data: buildVideoObjectJsonLd({
        name: video.description,
        description: video.description,
        thumbnailUrl: `${base}/${video.posterStorageKey}/1600.jpg`,
        contentUrl: `${base}/${video.storageKey}/${mp4.file}`,
        uploadDate: video.uploadedAt,
        durationMs: video.durationMs,
      }),
      },
    ];
  });
}

/** One product video (docs/plans/hero-carousel-and-product-video.md §5), emitted next to the
 * ProductGroup rather than nested in it: Google's video rich results read standalone VideoObjects. */
export function buildVideoObjectJsonLd(input: VideoObjectJsonLdInput): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: input.name,
    description: input.description,
    thumbnailUrl: [input.thumbnailUrl],
    contentUrl: input.contentUrl,
    uploadDate: input.uploadDate,
    duration: isoDuration(input.durationMs),
  };
}

// ---------- Blog "Catatan Ammari" (docs/plans/blog.md §7.2) ----------

export const BLOG_BREADCRUMB_NAME = "Catatan Ammari";

/** A BlogPosting is always authored and published by the Organization (owner answer 6, never a
 * person). `@id` ties it to the homepage's Organization entity. */
function organizationRef(origin: string): JsonLd {
  return { "@type": "Organization", "@id": `${origin}/#organization`, name: SITE_NAME, url: `${origin}/` };
}

export interface BlogPostingJsonLdInput {
  origin: string;
  slug: string;
  /** The post title, at most 110 characters in `headline` (Google's limit). */
  headline: string;
  description: string;
  /** Absolute: the same image as og:image. */
  image: string;
  datePublished: Date;
  /** max(published_at, content_updated_at). */
  dateModified: Date;
}

export function buildBlogPostingJsonLd(input: BlogPostingJsonLdInput): JsonLd {
  const url = `${input.origin}/blog/${input.slug}`;
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    "@id": `${url}#blogposting`,
    headline: input.headline.length > 110 ? `${input.headline.slice(0, 109).trimEnd()}…` : input.headline,
    description: input.description,
    image: [input.image],
    url,
    datePublished: input.datePublished.toISOString(),
    dateModified: input.dateModified.toISOString(),
    inLanguage: "id-ID",
    author: organizationRef(input.origin),
    publisher: { ...organizationRef(input.origin), logo: { "@type": "ImageObject", url: `${input.origin}${ORGANIZATION_LOGO_PATH}` } },
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    isPartOf: { "@id": `${input.origin}/blog#blog` },
  };
}

/** /blog: the Blog entity with the posts of the page shown, as stubs. */
export function buildBlogJsonLd(params: {
  origin: string;
  description: string;
  posts: readonly { slug: string; title: string; datePublished: Date }[];
}): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "Blog",
    "@id": `${params.origin}/blog#blog`,
    url: `${params.origin}/blog`,
    name: BLOG_BREADCRUMB_NAME,
    description: params.description,
    inLanguage: "id-ID",
    publisher: { "@id": `${params.origin}/#organization` },
    blogPost: params.posts.map((post) => ({
      "@type": "BlogPosting",
      "@id": `${params.origin}/blog/${post.slug}#blogposting`,
      headline: post.title.length > 110 ? `${post.title.slice(0, 109).trimEnd()}…` : post.title,
      url: `${params.origin}/blog/${post.slug}`,
      datePublished: post.datePublished.toISOString(),
    })),
  };
}
