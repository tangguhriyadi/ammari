import { describe, expect, test } from "vitest";
import { buildBlogJsonLd, buildBlogPostingJsonLd, buildBreadcrumbJsonLd, buildHomeVideoObjectsJsonLd, buildOrganizationJsonLd, buildProductJsonLd, buildVideoObjectJsonLd, buildWebSiteJsonLd, isoDuration, serializeJsonLd, type ProductJsonLdInput } from "./json-ld";

const ORIGIN = "https://ammari.id";

const PRODUCT: ProductJsonLdInput = {
  origin: ORIGIN,
  productGroupId: "gamis-aira",
  name: "Gamis Aira",
  description: "Gamis syar'i premium.",
  url: `${ORIGIN}/products/gamis-aira`,
  images: ["https://img.ammari.id/p/1/1600.webp", "https://img.ammari.id/p/2/1600.webp"],
  price: 229_000,
  priceValidUntil: undefined,
  variants: [
    { sku: "AIR-BEI-M", colorId: "c-beige", colorName: "Beige", size: "M", image: "https://img.ammari.id/b/1600.webp", available: true },
    { sku: "AIR-BEI-L", colorId: "c-beige", colorName: "Beige", size: "L", image: "https://img.ammari.id/b/1600.webp", available: false },
  ],
};

// A hand-kept subset of the schema.org vocabulary (https://schema.org/<Type>, properties
// including inherited Thing/Product ones) for every type the builders emit. A property or @type
// outside it fails the test, so a typo ("availabilty") or a property on the wrong type
// ("shippingDetails" on Product instead of Offer) can't ship.
const SCHEMA_ORG: Record<string, readonly string[]> = {
  ProductGroup: ["@context", "@id", "name", "description", "url", "image", "brand", "productGroupID", "variesBy", "hasVariant", "sku", "offers"],
  Product: ["@context", "@id", "name", "description", "url", "image", "brand", "sku", "color", "size", "offers", "isVariantOf"],
  Offer: ["url", "priceCurrency", "price", "priceValidUntil", "availability", "itemCondition", "seller", "hasMerchantReturnPolicy", "shippingDetails"],
  MerchantReturnPolicy: [
    "applicableCountry",
    "returnPolicyCountry",
    "returnPolicyCategory",
    "merchantReturnDays",
    "returnMethod",
    "returnFees",
    "refundType",
    "merchantReturnLink",
  ],
  OfferShippingDetails: ["shippingDestination", "shippingRate", "deliveryTime"],
  DefinedRegion: ["addressCountry", "addressRegion", "postalCode"],
  Brand: ["name"],
  Organization: ["@context", "@id", "name", "url", "logo", "email", "contactPoint", "sameAs"],
  ContactPoint: ["contactType", "email", "telephone", "url", "areaServed", "availableLanguage"],
  BreadcrumbList: ["@context", "itemListElement"],
  ListItem: ["position", "name", "item"],
  WebSite: ["@context", "@id", "name", "url", "description", "inLanguage", "publisher"],
};

const ENUM_VALUES: Record<string, readonly string[]> = {
  availability: ["https://schema.org/InStock", "https://schema.org/OutOfStock"],
  itemCondition: ["https://schema.org/NewCondition"],
  returnPolicyCategory: ["https://schema.org/MerchantReturnFiniteReturnWindow"],
  returnMethod: ["https://schema.org/ReturnByMail"],
  variesBy: ["https://schema.org/color", "https://schema.org/size"],
};

/** Every node with an @type must be a known type and use only that type's properties; enum-valued
 * properties must hold a schema.org enumeration member. Returns the problems found. */
function schemaOrgProblems(node: unknown, path = "$"): string[] {
  if (Array.isArray(node)) return node.flatMap((item, index) => schemaOrgProblems(item, `${path}[${index}]`));
  if (node === null || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  const problems: string[] = [];
  const type = record["@type"];
  if (typeof type === "string") {
    const allowed = SCHEMA_ORG[type];
    if (!allowed) problems.push(`${path}: unknown @type ${type}`);
    for (const key of Object.keys(record)) {
      if (key === "@type") continue;
      if (allowed && !allowed.includes(key)) problems.push(`${path}: ${type} has no property ${key}`);
    }
  }
  for (const [key, value] of Object.entries(record)) {
    const enumValues = ENUM_VALUES[key];
    if (enumValues) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (!enumValues.includes(item as string)) problems.push(`${path}.${key}: ${String(item)} is not a schema.org enumeration member`);
      }
    }
    problems.push(...schemaOrgProblems(value, `${path}.${key}`));
  }
  return problems;
}

describe("buildProductJsonLd", () => {
  test("a ProductGroup that only uses schema.org types and properties", () => {
    const ld = buildProductJsonLd(PRODUCT);
    expect(schemaOrgProblems(ld)).toEqual([]);
    expect(ld).toMatchObject({
      "@context": "https://schema.org",
      "@type": "ProductGroup",
      name: "Gamis Aira",
      description: "Gamis syar'i premium.",
      url: `${ORIGIN}/products/gamis-aira`,
      image: PRODUCT.images,
      brand: { "@type": "Brand", name: "Ammari" },
      productGroupID: "gamis-aira",
      variesBy: ["https://schema.org/color", "https://schema.org/size"],
    });
  });

  test("the vocabulary check itself catches a wrong property, type or enum value", () => {
    expect(schemaOrgProblems({ "@type": "Offer", availabilty: "x" })).toEqual(["$: Offer has no property availabilty"]);
    expect(schemaOrgProblems({ "@type": "Prodcut" })).toEqual(["$: unknown @type Prodcut"]);
    expect(schemaOrgProblems({ "@type": "Offer", availability: "InStock" })).toHaveLength(1);
  });

  test("one Product per colour/size variant with sku, color, size, image and its own IDR offer from real stock", () => {
    const variants = buildProductJsonLd(PRODUCT).hasVariant as Record<string, unknown>[];
    expect(variants).toHaveLength(2);
    expect(variants[0]).toEqual({
      "@type": "Product",
      sku: "AIR-BEI-M",
      name: "Gamis Aira - Beige / M",
      color: "Beige",
      size: "M",
      image: "https://img.ammari.id/b/1600.webp",
      brand: { "@type": "Brand", name: "Ammari" },
      offers: {
        "@type": "Offer",
        url: `${ORIGIN}/products/gamis-aira?color=c-beige`,
        priceCurrency: "IDR",
        price: 229_000,
        availability: "https://schema.org/InStock",
        itemCondition: "https://schema.org/NewCondition",
        seller: { "@type": "Organization", name: "Ammari" },
        hasMerchantReturnPolicy: {
          "@type": "MerchantReturnPolicy",
          applicableCountry: "ID",
          returnPolicyCountry: "ID",
          returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
          merchantReturnDays: 1,
          returnMethod: "https://schema.org/ReturnByMail",
          merchantReturnLink: `${ORIGIN}/returns-exchange`,
        },
        shippingDetails: { "@type": "OfferShippingDetails", shippingDestination: { "@type": "DefinedRegion", addressCountry: "ID" } },
      },
    });
    expect((variants[1]!.offers as Record<string, unknown>).availability).toBe("https://schema.org/OutOfStock");
  });

  test("an all-size product varies by colour only and its variants carry no size", () => {
    const ld = buildProductJsonLd({
      ...PRODUCT,
      variants: [{ sku: "AIR-BEI-ALL", colorId: "c-beige", colorName: "Beige", size: null, image: PRODUCT.images[0]!, available: true }],
    });
    expect(ld.variesBy).toEqual(["https://schema.org/color"]);
    expect((ld.hasVariant as Record<string, unknown>[])[0]).not.toHaveProperty("size");
    expect(schemaOrgProblems(ld)).toEqual([]);
  });

  test("a discount with an end carries priceValidUntil on every offer", () => {
    const variants = buildProductJsonLd({ ...PRODUCT, priceValidUntil: "2026-11-30" }).hasVariant as Record<string, Record<string, unknown>>[];
    expect(variants.map((variant) => variant.offers!.priceValidUntil)).toEqual(["2026-11-30", "2026-11-30"]);
  });

  test("an empty description is left out rather than sent empty", () => {
    expect(buildProductJsonLd({ ...PRODUCT, description: "" })).not.toHaveProperty("description");
  });

  test("the group url never carries ?color=", () => {
    expect(buildProductJsonLd(PRODUCT).url).not.toContain("?");
  });
});

describe("schema.org vocabulary of the other builders", () => {
  test("Organization (with sameAs), WebSite and BreadcrumbList", () => {
    expect(
      schemaOrgProblems([
        buildOrganizationJsonLd({ origin: ORIGIN, supportEmail: null, whatsappNumber: null, sameAs: ["https://www.tiktok.com/@ammari.id"] }),
        buildWebSiteJsonLd({ origin: ORIGIN, description: "x" }),
        buildBreadcrumbJsonLd([{ name: "Beranda", url: `${ORIGIN}/` }]),
      ]),
    ).toEqual([]);
  });
});

describe("buildOrganizationJsonLd", () => {
  test("uses store settings when set", () => {
    const ld = buildOrganizationJsonLd({ origin: ORIGIN, supportEmail: "halo@ammari.id", whatsappNumber: "6281234567890" });
    expect(ld).toMatchObject({
      "@type": "Organization",
      "@id": `${ORIGIN}/#organization`,
      name: "Ammari",
      url: `${ORIGIN}/`,
      logo: `${ORIGIN}/logos/ammari-mark-512.png`,
      email: "halo@ammari.id",
    });
    expect(ld.contactPoint).toEqual([
      {
        "@type": "ContactPoint",
        contactType: "customer service",
        email: "halo@ammari.id",
        telephone: "+6281234567890",
        url: "https://wa.me/6281234567890",
        areaServed: "ID",
        availableLanguage: ["id"],
      },
    ]);
    expect(ld).not.toHaveProperty("sameAs");
  });

  test("falls back to the owner's contact when settings are empty", () => {
    const ld = buildOrganizationJsonLd({ origin: ORIGIN, supportEmail: null, whatsappNumber: " " });
    expect(ld.email).toBe("ammariofc@gmail.com");
    expect((ld.contactPoint as Record<string, unknown>[])[0]).toMatchObject({ telephone: "+6288808541442", url: "https://wa.me/6288808541442" });
  });

  test("a local 08 number gets the country code; a number with no digits falls back", () => {
    expect(buildOrganizationJsonLd({ origin: ORIGIN, supportEmail: null, whatsappNumber: "0812-3456-7890" }).contactPoint).toMatchObject([
      { telephone: "+6281234567890", url: "https://wa.me/6281234567890" },
    ]);
    expect(buildOrganizationJsonLd({ origin: ORIGIN, supportEmail: null, whatsappNumber: "WA" }).contactPoint).toMatchObject([{ telephone: "+6288808541442" }]);
  });

  test("sameAs only when social links exist", () => {
    const ld = buildOrganizationJsonLd({ origin: ORIGIN, supportEmail: null, whatsappNumber: null, sameAs: ["https://instagram.com/ammari"] });
    expect(ld.sameAs).toEqual(["https://instagram.com/ammari"]);
  });
});

describe("buildWebSiteJsonLd", () => {
  test("WebSite in Indonesian, published by the Organization", () => {
    expect(buildWebSiteJsonLd({ origin: ORIGIN, description: "Gamis syar'i." })).toEqual({
      "@context": "https://schema.org",
      "@type": "WebSite",
      "@id": `${ORIGIN}/#website`,
      name: "Ammari",
      url: `${ORIGIN}/`,
      description: "Gamis syar'i.",
      inLanguage: "id-ID",
      publisher: { "@id": `${ORIGIN}/#organization` },
    });
  });
});

describe("buildBreadcrumbJsonLd", () => {
  test("ListItems numbered from 1, in order", () => {
    expect(
      buildBreadcrumbJsonLd([
        { name: "Beranda", url: `${ORIGIN}/` },
        { name: "Gamis Aira", url: `${ORIGIN}/products/gamis-aira` },
      ]),
    ).toEqual({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Beranda", item: `${ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: "Gamis Aira", item: `${ORIGIN}/products/gamis-aira` },
      ],
    });
  });
});

describe("serializeJsonLd", () => {
  test("a name containing </script> cannot close the tag, and the JSON still parses to the same value", () => {
    const data = buildProductJsonLd({ ...PRODUCT, name: 'Gamis </script><script>alert("x")</script> & <!-- Aira' });
    const serialized = serializeJsonLd(data);
    expect(serialized).not.toMatch(/<|>|&/);
    expect(JSON.parse(serialized)).toEqual(data);
  });

  test("line and paragraph separators are escaped", () => {
    const serialized = serializeJsonLd({ name: "a b c" });
    expect(serialized).toBe('{"name":"a\\u2028b\\u2029c"}');
    expect(JSON.parse(serialized)).toEqual({ name: "a b c" });
  });
});

describe("VideoObject (product videos)", () => {
  test("has every field Google reads, with an ISO 8601 duration", () => {
    expect(
      buildVideoObjectJsonLd({
        name: "Video Cyra 1",
        description: "Gamis syar'i",
        thumbnailUrl: "https://img.example/v/poster-a/1600.jpg",
        contentUrl: "https://img.example/v/1080.mp4",
        uploadDate: "2026-12-21T03:00:00.000Z",
        durationMs: 65_400,
      }),
    ).toEqual({
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: "Video Cyra 1",
      description: "Gamis syar'i",
      thumbnailUrl: ["https://img.example/v/poster-a/1600.jpg"],
      contentUrl: "https://img.example/v/1080.mp4",
      uploadDate: "2026-12-21T03:00:00.000Z",
      duration: "PT1M5S",
    });
  });

  test("isoDuration", () => {
    expect(isoDuration(9_000)).toBe("PT9S");
    expect(isoDuration(60_000)).toBe("PT1M");
    expect(isoDuration(200)).toBe("PT1S");
  });
});

describe("buildHomeVideoObjectsJsonLd (homepage Video section)", () => {
  const base = "https://media.example.test";
  const clip = (id: string, renditions: { file: string; mime: string; width: number; height: number }[]) => ({
    id,
    description: `Model memakai gamis ${id}`,
    storageKey: `prod/videos/${id}`,
    posterStorageKey: `prod/videos/${id}/poster-a`,
    renditions,
    durationMs: 12_400,
    uploadedAt: "2026-12-20T03:00:00.000Z",
  });

  test("one VideoObject per clip: name/description from the description, JPEG poster thumbnail, 1080 MP4 contentUrl, uploadDate", () => {
    const objects = buildHomeVideoObjectsJsonLd(
      [
        clip("v1", [
          { file: "720.mp4", mime: "video/mp4", width: 720, height: 1280 },
          { file: "1080.mp4", mime: "video/mp4", width: 1080, height: 1920 },
          { file: "1080.webm", mime: "video/webm", width: 1080, height: 1920 },
        ]),
        clip("v2", [{ file: "720.webm", mime: "video/webm", width: 720, height: 1280 }]),
      ],
      base,
    );
    expect(objects.map((object) => object.id)).toEqual(["v1"]);
    expect(objects.map((object) => object.data)).toEqual([
      {
        "@context": "https://schema.org",
        "@type": "VideoObject",
        name: "Model memakai gamis v1",
        description: "Model memakai gamis v1",
        thumbnailUrl: [`${base}/prod/videos/v1/poster-a/1600.jpg`],
        contentUrl: `${base}/prod/videos/v1/1080.mp4`,
        uploadDate: "2026-12-20T03:00:00.000Z",
        duration: isoDuration(12_400),
      },
    ]);
  });
});

describe("buildBlogPostingJsonLd", () => {
  const input = {
    origin: ORIGIN,
    slug: "tips-gamis",
    headline: "Tips memilih gamis",
    description: "Ringkasan.",
    image: "https://img.ammari.id/content/blog/p/i/og.jpg",
    datePublished: new Date("2026-12-20T03:00:00.000Z"),
    dateModified: new Date("2026-12-22T03:00:00.000Z"),
  };

  test("carries the headline, the OG image, both dates and an Organization author and publisher with a logo", () => {
    expect(buildBlogPostingJsonLd(input)).toMatchObject({
      "@type": "BlogPosting",
      headline: "Tips memilih gamis",
      description: "Ringkasan.",
      image: ["https://img.ammari.id/content/blog/p/i/og.jpg"],
      datePublished: "2026-12-20T03:00:00.000Z",
      dateModified: "2026-12-22T03:00:00.000Z",
      author: { "@type": "Organization", "@id": `${ORIGIN}/#organization`, name: "Ammari" },
      publisher: { "@type": "Organization", name: "Ammari", logo: { "@type": "ImageObject", url: `${ORIGIN}/logos/ammari-mark-512.png` } },
      mainEntityOfPage: { "@type": "WebPage", "@id": `${ORIGIN}/blog/tips-gamis` },
      isPartOf: { "@id": `${ORIGIN}/blog#blog` },
    });
  });

  test("a headline over 110 characters is cut with an ellipsis", () => {
    const ld = buildBlogPostingJsonLd({ ...input, headline: "x".repeat(130) }) as { headline: string };
    expect(ld.headline).toHaveLength(110);
    expect(ld.headline.endsWith("…")).toBe(true);
  });
});

describe("buildBlogJsonLd", () => {
  test("a Blog with the shown posts as stubs", () => {
    const ld = buildBlogJsonLd({ origin: ORIGIN, description: "d", posts: [{ slug: "a-b-c", title: "Judul", datePublished: new Date("2026-12-20T03:00:00.000Z") }] });
    expect(ld).toMatchObject({ "@type": "Blog", "@id": `${ORIGIN}/blog#blog`, blogPost: [{ "@type": "BlogPosting", url: `${ORIGIN}/blog/a-b-c`, headline: "Judul" }] });
  });
});

