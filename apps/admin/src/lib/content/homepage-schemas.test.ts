import { describe, expect, test } from "vitest";
import {
  buildLegacyHeroMirror,
  contentImageSchema,
  featureBlockContentSchema,
  heroContentSchema,
  heroSlideFromLegacy,
  heroSlideSchema,
  heroVideoIds,
  internalPathSchema,
  legacyHeroContentSchema,
  productGridContentSchema,
  whyAmmariContentSchema,
} from "./homepage-schemas";

const PRODUCT_ID = "11111111-1111-4111-8111-111111111111";
const COLOR_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_PRODUCT_ID = "33333333-3333-4333-8333-333333333333";

function image(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    storageKey: "content/hero/abc/",
    altText: "Model memakai gamis",
    width: 1600,
    height: 900,
    mobileStorageKey: null,
    mobileWidth: null,
    mobileHeight: null,
    ...overrides,
  };
}

describe("contentImageSchema", () => {
  test("accepts an image with no mobile crop", () => {
    expect(contentImageSchema.safeParse(image()).success).toBe(true);
  });

  test("accepts an image with a complete mobile crop", () => {
    const result = contentImageSchema.safeParse(
      image({ mobileStorageKey: "content/hero/def/", mobileWidth: 750, mobileHeight: 1000 }),
    );
    expect(result.success).toBe(true);
  });

  test("rejects a blank alt text", () => {
    expect(contentImageSchema.safeParse(image({ altText: "   " })).success).toBe(false);
  });

  test("rejects a partial mobile crop (storage key without width/height)", () => {
    const result = contentImageSchema.safeParse(image({ mobileStorageKey: "content/hero/def/" }));
    expect(result.success).toBe(false);
  });

  test("rejects a partial mobile crop (width/height without a storage key)", () => {
    const result = contentImageSchema.safeParse(image({ mobileWidth: 750, mobileHeight: 1000 }));
    expect(result.success).toBe(false);
  });
});

describe("legacyHeroContentSchema (pre-carousel shape)", () => {
  test("accepts an anchor CTA with no product reference", () => {
    const result = legacyHeroContentSchema.safeParse({
      eyebrow: "Koleksi Terbaru",
      headline: "Gamis Syar'i\nuntuk Setiap Momen",
      ctaLabel: "Belanja Sekarang",
      ctaTarget: { type: "anchor" },
      image: null,
    });
    expect(result.success).toBe(true);
  });

  test("accepts a product CTA with a color reference", () => {
    const result = legacyHeroContentSchema.safeParse({
      eyebrow: "",
      headline: "Headline",
      ctaLabel: "Lihat",
      ctaTarget: { type: "product", productId: PRODUCT_ID, fabricColorId: COLOR_ID },
      image: null,
    });
    expect(result.success).toBe(true);
  });

  test("rejects a blank headline", () => {
    const result = legacyHeroContentSchema.safeParse({
      eyebrow: "",
      headline: "   ",
      ctaLabel: "Lihat",
      ctaTarget: { type: "anchor" },
      image: null,
    });
    expect(result.success).toBe(false);
  });

  test("rejects a product CTA missing a productId", () => {
    const result = legacyHeroContentSchema.safeParse({
      eyebrow: "",
      headline: "Headline",
      ctaLabel: "Lihat",
      ctaTarget: { type: "product" },
      image: null,
    });
    expect(result.success).toBe(false);
  });

  test("rejects an unknown ctaTarget type", () => {
    const result = legacyHeroContentSchema.safeParse({
      eyebrow: "",
      headline: "Headline",
      ctaLabel: "Lihat",
      ctaTarget: { type: "category" },
      image: null,
    });
    expect(result.success).toBe(false);
  });

  test("accepts a real uploaded image", () => {
    const result = legacyHeroContentSchema.safeParse({
      eyebrow: "",
      headline: "Headline",
      ctaLabel: "Lihat",
      ctaTarget: { type: "anchor" },
      image: image(),
    });
    expect(result.success).toBe(true);
  });

  test("rejects an image missing required alt text", () => {
    const result = legacyHeroContentSchema.safeParse({
      eyebrow: "",
      headline: "Headline",
      ctaLabel: "Lihat",
      ctaTarget: { type: "anchor" },
      image: image({ altText: "" }),
    });
    expect(result.success).toBe(false);
  });
});

describe("productGridContentSchema", () => {
  test("accepts distinct tiles, including two tiles for the same product with different colors", () => {
    const result = productGridContentSchema.safeParse({
      title: "Pilihan Favorit",
      tiles: [
        { productId: PRODUCT_ID, fabricColorId: COLOR_ID },
        { productId: PRODUCT_ID, fabricColorId: null },
        { productId: OTHER_PRODUCT_ID, fabricColorId: null },
      ],
    });
    expect(result.success).toBe(true);
  });

  test("rejects a duplicate (productId, fabricColorId) pair", () => {
    const result = productGridContentSchema.safeParse({
      title: "Pilihan Favorit",
      tiles: [
        { productId: PRODUCT_ID, fabricColorId: COLOR_ID },
        { productId: PRODUCT_ID, fabricColorId: COLOR_ID },
      ],
    });
    expect(result.success).toBe(false);
  });

  test("rejects a duplicate null-color pair for the same product", () => {
    const result = productGridContentSchema.safeParse({
      title: "Pilihan Favorit",
      tiles: [
        { productId: PRODUCT_ID, fabricColorId: null },
        { productId: PRODUCT_ID, fabricColorId: null },
      ],
    });
    expect(result.success).toBe(false);
  });

  test("rejects a blank title", () => {
    const result = productGridContentSchema.safeParse({ title: "", tiles: [] });
    expect(result.success).toBe(false);
  });

  test("accepts an empty tile list", () => {
    const result = productGridContentSchema.safeParse({ title: "Pilihan Favorit", tiles: [] });
    expect(result.success).toBe(true);
  });
});

describe("featureBlockContentSchema", () => {
  test("accepts a complete feature block", () => {
    const result = featureBlockContentSchema.safeParse({
      title: "Judul",
      subtitle: "Subjudul",
      ctaLabel: "Lihat Produk",
      linkedProduct: { productId: PRODUCT_ID, fabricColorId: null },
      image: null,
    });
    expect(result.success).toBe(true);
  });

  test("rejects a missing linkedProduct", () => {
    const result = featureBlockContentSchema.safeParse({
      title: "Judul",
      subtitle: "Subjudul",
      ctaLabel: "Lihat Produk",
      image: null,
    });
    expect(result.success).toBe(false);
  });

  test("accepts a real uploaded image", () => {
    const result = featureBlockContentSchema.safeParse({
      title: "Judul",
      subtitle: "Subjudul",
      ctaLabel: "Lihat Produk",
      linkedProduct: { productId: PRODUCT_ID, fabricColorId: null },
      image: image(),
    });
    expect(result.success).toBe(true);
  });
});

describe("whyAmmariContentSchema", () => {
  function point(icon: string, title = "Judul") {
    return { icon, title, text: "Teks poin" };
  }

  test("accepts up to 4 points with valid icon keys", () => {
    const result = whyAmmariContentSchema.safeParse({
      eyebrow: "",
      heading: "Kenapa Pilih Kami",
      points: [
        point("syari_design"),
        point("premium_fabric"),
        point("careful_tailoring"),
        point("all_day_comfort"),
      ],
    });
    expect(result.success).toBe(true);
  });

  test("rejects a 5th point", () => {
    const result = whyAmmariContentSchema.safeParse({
      eyebrow: "",
      heading: "Kenapa Pilih Kami",
      points: [
        point("syari_design"),
        point("premium_fabric"),
        point("careful_tailoring"),
        point("all_day_comfort"),
        point("easy_care"),
      ],
    });
    expect(result.success).toBe(false);
  });

  test("rejects an unknown icon key", () => {
    const result = whyAmmariContentSchema.safeParse({
      eyebrow: "",
      heading: "Kenapa Pilih Kami",
      points: [point("not_a_real_icon")],
    });
    expect(result.success).toBe(false);
  });

  test("rejects a point with a blank title", () => {
    const result = whyAmmariContentSchema.safeParse({
      eyebrow: "",
      heading: "Kenapa Pilih Kami",
      points: [point("syari_design", "")],
    });
    expect(result.success).toBe(false);
  });
});

describe("hero carousel slides (docs/plans/hero-carousel-and-product-video.md §2.1)", () => {
  const slide = (overrides: Record<string, unknown> = {}) => ({
    id: "11111111-1111-4111-8111-111111111111",
    isActive: true,
    media: null,
    eyebrow: "",
    title: "Koleksi Raya",
    subtitle: "",
    ctaLabel: "",
    ctaTarget: { type: "anchor" },
    textTone: "dark",
    textPosition: "left",
    ...overrides,
  });
  const id = (n: number) => `11111111-1111-4111-8111-11111111111${n}`;

  test("slide 1 needs a headline; slides after it may have no text at all", () => {
    const first = heroContentSchema.safeParse({ slides: [slide({ title: "  " })] });
    expect(first.success).toBe(false);
    expect(first.error?.issues[0]).toMatchObject({ message: "Slide pertama wajib punya judul.", path: ["slides", 0, "title"] });
    const empty = { title: "", eyebrow: "", subtitle: "", ctaLabel: "" };
    expect(heroContentSchema.safeParse({ slides: [slide(), slide({ id: id(2), ...empty })] }).success).toBe(true);
  });

  test("moving or deleting so a titleless slide becomes slide 1 fails on that slide", () => {
    const titled = slide();
    const bare = slide({ id: id(2), title: "" });
    const reordered = heroContentSchema.safeParse({ slides: [bare, titled] });
    expect(reordered.success).toBe(false);
    expect(reordered.error?.issues[0]).toMatchObject({ message: "Slide pertama wajib punya judul.", path: ["slides", 0, "title"] });
    // Deleting slide 1 of [titled, bare] leaves [bare].
    expect(heroContentSchema.safeParse({ slides: [bare] }).success).toBe(false);
    // An inactive titled slide on top does not make a titleless first ACTIVE slide acceptable.
    const hidden = slide({ id: id(3), isActive: false });
    const result = heroContentSchema.safeParse({ slides: [hidden, bare] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["slides", 1, "title"]);
  });

  test("accepts 1 to 6 slides with at least one active, refuses 0, 7, all inactive and duplicate ids", () => {
    expect(heroContentSchema.safeParse({ slides: [slide()] }).success).toBe(true);
    expect(heroContentSchema.safeParse({ slides: Array.from({ length: 6 }, (_, n) => slide({ id: id(n) })) }).success).toBe(true);
    expect(heroContentSchema.safeParse({ slides: [] }).success).toBe(false);
    expect(heroContentSchema.safeParse({ slides: Array.from({ length: 7 }, (_, n) => slide({ id: id(n) })) }).success).toBe(false);
    expect(heroContentSchema.safeParse({ slides: [slide({ isActive: false })] }).success).toBe(false);
    expect(heroContentSchema.safeParse({ slides: [slide(), slide()] }).success).toBe(false);
  });

  test("text colour: optional (absent = default), accepts default/black/white, refuses anything else", () => {
    expect(heroSlideSchema.parse(slide()).textColor).toBeUndefined(); // absent reads as "default"
    for (const textColor of ["default", "black", "white"]) expect(heroSlideSchema.parse(slide({ textColor })).textColor).toBe(textColor);
    expect(heroSlideSchema.safeParse(slide({ textColor: "red" })).success).toBe(false);
  });

  test("text tone, position and media kinds are closed sets; a video needs a description", () => {
    expect(heroSlideSchema.safeParse(slide({ textTone: "red" })).success).toBe(false);
    expect(heroSlideSchema.safeParse(slide({ textPosition: "top" })).success).toBe(false);
    expect(heroSlideSchema.safeParse(slide({ media: { kind: "video", videoId: id(2), altText: "Model berjalan" } })).success).toBe(true);
    expect(heroSlideSchema.safeParse(slide({ media: { kind: "video", videoId: id(2), altText: " " } })).success).toBe(false);
    expect(heroSlideSchema.safeParse(slide({ media: { kind: "gif", url: "x" } })).success).toBe(false);
  });

  test("a button path must stay on this site", () => {
    for (const path of ["/", "/products/cyra", "/products/cyra?color=abc#ukuran", "/about-us"]) {
      expect(internalPathSchema.safeParse(path).success, path).toBe(true);
    }
    for (const path of ["//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "products/cyra", "/a b", `/${"a".repeat(200)}`]) {
      expect(internalPathSchema.safeParse(path).success, path).toBe(false);
    }
  });

  test("the legacy mirror follows the first ACTIVE slide; path targets mirror as the anchor, video slides as no image", () => {
    const image = { storageKey: "k", altText: "a", width: 10, height: 10, mobileStorageKey: null, mobileWidth: null, mobileHeight: null };
    const slides = heroContentSchema.parse({
      slides: [
        slide({ id: id(1), isActive: false, title: "Hidden" }),
        slide({ id: id(2), title: "Shown", eyebrow: "E", ctaLabel: "Lihat", ctaTarget: { type: "path", path: "/about" }, media: { kind: "image", image } }),
      ],
    }).slides;
    expect(buildLegacyHeroMirror(slides)).toEqual({ eyebrow: "E", headline: "Shown", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image });
    const videoOnly = heroContentSchema.parse({ slides: [slide({ media: { kind: "video", videoId: id(3), altText: "v" } })] }).slides;
    expect(buildLegacyHeroMirror(videoOnly).image).toBeNull();
  });

  test("a pre-carousel hero becomes one dark, left-aligned slide; video ids are collected from any shape", () => {
    const legacy = legacyHeroContentSchema.parse({ eyebrow: "", headline: "H", ctaLabel: "L", ctaTarget: { type: "anchor" }, image: null });
    expect(heroSlideFromLegacy(legacy, id(4))).toMatchObject({ id: id(4), title: "H", media: null, textTone: "dark", textPosition: "left" });
    expect(heroVideoIds({ slides: [slide({ media: { kind: "video", videoId: "v1", altText: "a" } }), slide(), null] })).toEqual(["v1"]);
    expect(heroVideoIds("garbage")).toEqual([]);
  });
});
