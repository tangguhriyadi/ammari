import { describe, expect, test } from "vitest";
import {
  buildLegacyHeroMirror,
  contentImageSchema,
  featureBlockContentSchema,
  heroContentSchema,
  heroSlideFromLegacy,
  heroSlideSchema,
  heroVideoIds,
  homeVideoContentSchema,
  homeVideoIds,
  homeVideoPublishBlocker,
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

  test("headline, eyebrow and body are optional on every slide, including slide 1", () => {
    const empty = { title: "", eyebrow: "", subtitle: "", ctaLabel: "" };
    expect(heroContentSchema.safeParse({ slides: [slide(empty)] }).success).toBe(true);
    expect(heroContentSchema.safeParse({ slides: [slide({ title: "   " }), slide({ id: id(2), ...empty })] }).success).toBe(true);
    // Reordering or deleting so a titleless slide is first is fine too.
    expect(heroContentSchema.safeParse({ slides: [slide({ id: id(2), title: "" }), slide()] }).success).toBe(true);
  });

  test("the video description stays required on a video slide", () => {
    const media = { kind: "video", videoId: id(3), altText: " " };
    expect(heroContentSchema.safeParse({ slides: [slide({ title: "", media })] }).success).toBe(false);
    expect(heroContentSchema.safeParse({ slides: [slide({ title: "", media: { ...media, altText: "Gamis berputar" } })] }).success).toBe(true);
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

describe("homeVideoContentSchema (homepage Video section)", () => {
  const VIDEO_IDS = [
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
  ];
  const item = (index: number, overrides: Record<string, unknown> = {}) => ({
    videoId: VIDEO_IDS[index]!,
    description: `Model memakai gamis ${index + 1}`,
    linkedProductId: null,
    ...overrides,
  });
  const content = (videos: unknown[], overrides: Record<string, unknown> = {}) => ({ title: "", subtitle: "", videos, ...overrides });

  test("accepts 1 to 3 videos, title and subtitle optional, a linked product optional", () => {
    expect(homeVideoContentSchema.safeParse(content([item(0)])).success).toBe(true);
    expect(homeVideoContentSchema.safeParse(content([item(0), item(1, { linkedProductId: PRODUCT_ID }), item(2)], { title: "Lihat gerakannya", subtitle: "Bahan jatuh" })).success).toBe(true);
  });

  test("refuses no video and more than 3 videos", () => {
    const none = homeVideoContentSchema.safeParse(content([]));
    expect(none.success).toBe(false);
    expect(none.error?.issues[0]?.message).toBe("Minimal 1 video.");
    const four = homeVideoContentSchema.safeParse(content([item(0), item(1), item(2), item(3)]));
    expect(four.success).toBe(false);
    expect(four.error?.issues[0]?.message).toBe("Maksimal 3 video.");
  });

  test("the video description is required (blank after trimming is refused) and capped at 200", () => {
    const blank = homeVideoContentSchema.safeParse(content([item(0, { description: "   " })]));
    expect(blank.success).toBe(false);
    expect(blank.error?.issues[0]?.message).toBe("Deskripsi video wajib diisi.");
    expect(homeVideoContentSchema.safeParse(content([item(0, { description: "x".repeat(201) })])).success).toBe(false);
  });

  test("refuses the same video twice, a non-uuid video or product id, and an over-long title", () => {
    expect(homeVideoContentSchema.safeParse(content([item(0), item(0)])).success).toBe(false);
    expect(homeVideoContentSchema.safeParse(content([item(0, { videoId: "x" })])).success).toBe(false);
    expect(homeVideoContentSchema.safeParse(content([item(0, { linkedProductId: "x" })])).success).toBe(false);
    expect(homeVideoContentSchema.safeParse(content([item(0)], { title: "x".repeat(101) })).success).toBe(false);
  });

  test("homeVideoIds reads ids from any shape", () => {
    expect(homeVideoIds(content([item(0), item(1)]))).toEqual([VIDEO_IDS[0], VIDEO_IDS[1]]);
    expect(homeVideoIds({})).toEqual([]);
    expect(homeVideoIds(null)).toEqual([]);
    expect(homeVideoIds({ videos: [{ videoId: 3 }, null] })).toEqual([]);
  });

  test("publishing is blocked while any video of the visible section is not ready", () => {
    const section = { isVisible: true, content: content([item(0), item(1)]) };
    const ready = new Map([
      [VIDEO_IDS[0]!, "ready"],
      [VIDEO_IDS[1]!, "ready"],
    ]);
    expect(homeVideoPublishBlocker(section, ready)).toBeNull();
    for (const status of ["uploading", "processing", "failed"]) {
      const statuses = new Map([...ready, [VIDEO_IDS[1]!, status]]);
      expect(homeVideoPublishBlocker(section, statuses)).toBe('Video 2 di bagian Video belum siap. Tunggu sampai statusnya "Siap" sebelum menerbitkan.');
    }
    // A deleted video (no status at all) blocks too.
    expect(homeVideoPublishBlocker(section, new Map([[VIDEO_IDS[0]!, "ready"]]))).toMatch(/^Video 2 /);
    // A hidden section, or an empty (never edited) one, never blocks.
    expect(homeVideoPublishBlocker({ ...section, isVisible: false }, new Map())).toBeNull();
    expect(homeVideoPublishBlocker({ isVisible: true, content: {} }, new Map())).toBeNull();
  });
});
