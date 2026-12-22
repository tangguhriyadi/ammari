import { describe, expect, test } from "vitest";
import type { PricedProductTile } from "@/lib/content/storefront-price";
import type { HeroCtaTargetView, HeroSlideView, HomepageView } from "./homepage-view";
import { collectHomepageProductRefs, collectHomepageVideoIds, resolveHomepageView } from "./homepage-resolve";

function slideOf(overrides: Partial<HeroSlideView> = {}): HeroSlideView {
  return {
    id: "s1",
    eyebrow: "x",
    title: "x",
    subtitle: "",
    ctaLabel: "x",
    ctaTarget: { type: "anchor" },
    image: null,
    video: null,
    textTone: "dark",
    textColor: "default",
    textPosition: "left",
    ...overrides,
  };
}

function heroOf(ctaTarget: HeroCtaTargetView): HomepageView["hero"] {
  return { slides: [slideOf({ ctaTarget })] };
}

function tile(overrides: Partial<PricedProductTile> = {}): PricedProductTile {
  return {
    productId: "p1",
    fabricColorId: null,
    name: "Gamis Flowy Straight",
    slug: "gamis-flowy-straight",
    price: { listPrice: 269_000, unitPrice: 269_000, discounted: false, percentOff: null },
    colorName: "Beige",
    colorCount: 1,
    soldOut: false,
    image: null,
    ...overrides,
  };
}

function baseView(overrides: Partial<HomepageView> = {}): HomepageView {
  return { hero: null, productGrid: null, homeVideo: null, featureBlock: null, whyAmmari: null, ...overrides };
}

describe("collectHomepageProductRefs", () => {
  test("gathers refs from hero's product CTA, every grid tile, and the feature block's linked product, deduped", () => {
    const view = baseView({
      hero: heroOf({ type: "product", ref: { productId: "p1", fabricColorId: null } }),
      productGrid: { title: "x", tiles: [{ productId: "p1", fabricColorId: null }, { productId: "p2", fabricColorId: "c1" }] },
      featureBlock: { title: "x", subtitle: "x", ctaLabel: "x", linkedProduct: { productId: "p2", fabricColorId: "c1" }, image: null },
    });
    const refs = collectHomepageProductRefs(view);
    expect(refs).toEqual([
      { productId: "p1", fabricColorId: null },
      { productId: "p2", fabricColorId: "c1" },
    ]);
  });

  test("an anchor-type hero CTA contributes no ref", () => {
    const view = baseView({ hero: heroOf({ type: "anchor" }) });
    expect(collectHomepageProductRefs(view)).toEqual([]);
  });
});

describe("resolveHomepageView", () => {
  test("a product-type hero CTA resolves to the product's URL, with ?color= when a colour is pinned", () => {
    const view = baseView({ hero: heroOf({ type: "product", ref: { productId: "p1", fabricColorId: "c1" } }) });
    const resolved = resolveHomepageView(view, [tile({ productId: "p1", fabricColorId: "c1", slug: "gamis-x" })]);
    expect(resolved.hero?.slides[0]?.ctaHref).toBe("/products/gamis-x?color=c1");
  });

  test("a hero CTA pointing at a since-deleted product falls back to the #koleksi anchor", () => {
    const view = baseView({ hero: heroOf({ type: "product", ref: { productId: "gone", fabricColorId: null } }) });
    const resolved = resolveHomepageView(view, []);
    expect(resolved.hero?.slides[0]?.ctaHref).toBe("#koleksi");
  });

  test("an anchor-type hero CTA always resolves to #koleksi", () => {
    const view = baseView({ hero: heroOf({ type: "anchor" }) });
    expect(resolveHomepageView(view, []).hero?.slides[0]?.ctaHref).toBe("#koleksi");
  });

  test("a product grid drops tiles that didn't resolve, keeping the ones that did", () => {
    const view = baseView({ productGrid: { title: "Koleksi", tiles: [{ productId: "p1", fabricColorId: null }, { productId: "gone", fabricColorId: null }] } });
    const resolved = resolveHomepageView(view, [tile({ productId: "p1" })]);
    expect(resolved.productGrid?.tiles.map((t) => t.productId)).toEqual(["p1"]);
  });

  test("a product grid where EVERY tile fails to resolve is treated as empty — not rendered", () => {
    const view = baseView({ productGrid: { title: "Koleksi", tiles: [{ productId: "gone", fabricColorId: null }] } });
    const resolved = resolveHomepageView(view, []);
    expect(resolved.productGrid).toBeNull();
  });

  test("a feature block whose linked product fails to resolve is treated as empty — not rendered", () => {
    const view = baseView({ featureBlock: { title: "x", subtitle: "x", ctaLabel: "x", linkedProduct: { productId: "gone", fabricColorId: null }, image: null } });
    const resolved = resolveHomepageView(view, []);
    expect(resolved.featureBlock).toBeNull();
  });

  test("a feature block whose linked product resolves gets a real href", () => {
    const view = baseView({ featureBlock: { title: "x", subtitle: "x", ctaLabel: "Lihat", linkedProduct: { productId: "p2", fabricColorId: null }, image: null } });
    const resolved = resolveHomepageView(view, [tile({ productId: "p2", slug: "outer-dress" })]);
    expect(resolved.featureBlock?.href).toBe("/products/outer-dress");
    expect(resolved.featureBlock?.linkedProduct.slug).toBe("outer-dress");
  });

  test("why_ammari passes through unchanged — nothing in it needs product resolution", () => {
    const view = baseView({ whyAmmari: { eyebrow: "x", heading: "x", points: [{ icon: "easy_care", title: "x", text: "x" }] } });
    expect(resolveHomepageView(view, []).whyAmmari).toEqual(view.whyAmmari);
  });
});

describe("hero carousel slides", () => {
  const readyVideo = {
    storageKey: "local/videos/v1",
    renditions: [{ file: "720.mp4", mime: "video/mp4", width: 720, height: 1280 }],
    posterStorageKey: "local/videos/v1/poster-a",
    posterWidth: 1080,
    posterHeight: 1920,
  };

  test("a path target links to that path; every slide resolves on its own", () => {
    const view = baseView({
      hero: { slides: [slideOf({ id: "a", ctaTarget: { type: "path", path: "/about" } }), slideOf({ id: "b" })] },
    });
    const resolved = resolveHomepageView(view, []);
    expect(resolved.hero?.slides.map((slide) => slide.ctaHref)).toEqual(["/about", "#koleksi"]);
  });

  test("a video slide shows only once its video is ready; the hero disappears only when no slide is left", () => {
    const videoSlide = slideOf({ id: "v", video: { videoId: "v1", altText: "Model berjalan" } });
    const view = baseView({ hero: { slides: [videoSlide, slideOf({ id: "img" })] } });
    expect(collectHomepageVideoIds(view)).toEqual(["v1"]);

    const notReady = resolveHomepageView(view, [], new Map());
    expect(notReady.hero?.slides.map((slide) => slide.id)).toEqual(["img"]);

    const ready = resolveHomepageView(view, [], new Map([["v1", { ...readyVideo, width: 1080, height: 1920, durationMs: 9000, uploadedAt: "2026-12-20T03:00:00.000Z" }]]));
    // Only the fields the carousel uses (no duration/upload date on a hero slide).
    expect(ready.hero?.slides[0]?.video).toEqual({ ...readyVideo, altText: "Model berjalan" });

    const onlyVideo = resolveHomepageView(baseView({ hero: { slides: [videoSlide] } }), [], new Map());
    expect(onlyVideo.hero).toBeNull();
  });
});

describe("homepage Video section", () => {
  const ready = (id: string, overrides: Record<string, unknown> = {}) => ({
    storageKey: `local/videos/${id}`,
    renditions: [{ file: "1080.mp4", mime: "video/mp4", width: 1080, height: 1920 }],
    posterStorageKey: `local/videos/${id}/poster-a`,
    posterWidth: 1080,
    posterHeight: 1920,
    width: 1080,
    height: 1920,
    durationMs: 12_000,
    uploadedAt: "2026-12-20T03:00:00.000Z",
    ...overrides,
  });
  const section = (videos: { videoId: string; linkedProduct?: { productId: string; fabricColorId: null } | null }[]) =>
    baseView({
      homeVideo: {
        title: "Lihat gerakannya",
        subtitle: "Bahan jatuh",
        videos: videos.map((video) => ({ videoId: video.videoId, description: `Deskripsi ${video.videoId}`, linkedProduct: video.linkedProduct ?? null })),
      },
    });

  test("video ids and linked products are collected alongside the hero's", () => {
    const view = { ...section([{ videoId: "v1", linkedProduct: { productId: "p9", fabricColorId: null } }, { videoId: "v2" }]), hero: { slides: [slideOf({ video: { videoId: "h1", altText: "x" } })] } };
    expect(collectHomepageVideoIds(view)).toEqual(["h1", "v1", "v2"]);
    expect(collectHomepageProductRefs(view)).toContainEqual({ productId: "p9", fabricColorId: null });
  });

  test("ready clips resolve in order with their own dimensions; a linked product becomes a product link with its name", () => {
    const view = section([{ videoId: "v1", linkedProduct: { productId: "p1", fabricColorId: null } }, { videoId: "v2" }]);
    const resolved = resolveHomepageView(view, [tile()], new Map([["v1", ready("v1")], ["v2", ready("v2", { width: 1920, height: 1080 })]]));
    expect(resolved.homeVideo).toEqual({
      title: "Lihat gerakannya",
      subtitle: "Bahan jatuh",
      videos: [
        { ...ready("v1"), id: "v1", description: "Deskripsi v1", href: "/products/gamis-flowy-straight", productName: "Gamis Flowy Straight" },
        { ...ready("v2", { width: 1920, height: 1080 }), id: "v2", description: "Deskripsi v2", href: null, productName: null },
      ],
    });
  });

  test("a clip that is not ready is left out; the section is dropped when none is ready; an unresolved product drops only the link", () => {
    const view = section([{ videoId: "v1", linkedProduct: { productId: "gone", fabricColorId: null } }, { videoId: "v2" }]);
    const partly = resolveHomepageView(view, [tile()], new Map([["v1", ready("v1")]]));
    expect(partly.homeVideo?.videos.map((video) => [video.id, video.href])).toEqual([["v1", null]]);
    expect(resolveHomepageView(view, [], new Map()).homeVideo).toBeNull();
  });
});
