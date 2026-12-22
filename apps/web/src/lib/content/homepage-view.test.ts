import { describe, expect, test } from "vitest";
import type { HomepageSectionContent } from "@ammari/db/storefront";
import { buildHomepageView } from "./homepage-view";

function sections(overrides: Partial<Record<HomepageSectionContent["key"], Partial<HomepageSectionContent>>>): HomepageSectionContent[] {
  const defaults: Record<HomepageSectionContent["key"], HomepageSectionContent> = {
    hero: { key: "hero", isVisible: true, content: { headline: "Graceful in every thread", eyebrow: "Koleksi", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: null } },
    product_grid: { key: "product_grid", isVisible: true, content: { title: "Koleksi perdana", tiles: [{ productId: "p1", fabricColorId: null }] } },
    video: { key: "video", isVisible: true, content: {} },
    feature_block: { key: "feature_block", isVisible: true, content: { title: "Outer Dress", subtitle: "Dalam dan luar satu warna", ctaLabel: "Lihat", linkedProduct: { productId: "p2", fabricColorId: "c1" }, image: null } },
    why_ammari: { key: "why_ammari", isVisible: true, content: { eyebrow: "Kenapa Ammari", heading: "Nyaman dipakai seharian", points: [{ icon: "easy_care", title: "Mudah dirawat", text: "Cukup dicuci biasa" }] } },
  };
  const merged = { ...defaults };
  for (const key of Object.keys(overrides) as HomepageSectionContent["key"][]) {
    merged[key] = { ...defaults[key], ...overrides[key] } as HomepageSectionContent;
  }
  return Object.values(merged);
}

describe("buildHomepageView", () => {
  test("hidden sections (isVisible: false) are not rendered, regardless of content", () => {
    const view = buildHomepageView(sections({ hero: { isVisible: false } }));
    expect(view.hero).toBeNull();
    expect(view.productGrid).not.toBeNull();
  });

  test("a never-published section (content: null) is not rendered", () => {
    const view = buildHomepageView(sections({ feature_block: { isVisible: true, content: null } }));
    expect(view.featureBlock).toBeNull();
  });

  test("an empty product grid (no tiles) is treated as empty, not rendered", () => {
    const view = buildHomepageView(sections({ product_grid: { content: { title: "Koleksi", tiles: [] } } }));
    expect(view.productGrid).toBeNull();
  });

  test("a hero with no headline is treated as empty, not rendered", () => {
    const view = buildHomepageView(sections({ hero: { content: { headline: "", eyebrow: "x", ctaLabel: "x", ctaTarget: { type: "anchor" }, image: null } } }));
    expect(view.hero).toBeNull();
  });

  test("a feature block with no linked product is treated as empty, not rendered", () => {
    const view = buildHomepageView(sections({ feature_block: { content: { title: "x", subtitle: "x", ctaLabel: "x", linkedProduct: {}, image: null } } }));
    expect(view.featureBlock).toBeNull();
  });

  test("a why_ammari point with an unrecognized icon key is skipped, not crashed on", () => {
    const view = buildHomepageView(
      sections({
        why_ammari: {
          content: {
            eyebrow: "x",
            heading: "x",
            points: [
              { icon: "not_a_real_icon", title: "Bad point", text: "x" },
              { icon: "easy_care", title: "Good point", text: "x" },
            ],
          },
        },
      }),
    );
    expect(view.whyAmmari?.points.map((p) => p.title)).toEqual(["Good point"]);
  });

  test("why_ammari points are capped at 4, even if the stored content somehow has more", () => {
    const points = Array.from({ length: 6 }, (_, i) => ({ icon: "easy_care", title: `Point ${i}`, text: "x" }));
    const view = buildHomepageView(sections({ why_ammari: { content: { eyebrow: "x", heading: "x", points } } }));
    expect(view.whyAmmari?.points.length).toBe(4);
  });

  test("hero's product CTA target resolves the embedded product ref; malformed refs fall back to anchor", () => {
    const withProduct = buildHomepageView(
      sections({ hero: { content: { headline: "x", eyebrow: "x", ctaLabel: "x", ctaTarget: { type: "product", productId: "p1", fabricColorId: null }, image: null } } }),
    );
    expect(withProduct.hero?.slides[0]?.ctaTarget).toEqual({ type: "product", ref: { productId: "p1", fabricColorId: null } });

    const malformed = buildHomepageView(
      sections({ hero: { content: { headline: "x", eyebrow: "x", ctaLabel: "x", ctaTarget: { type: "product" }, image: null } } }),
    );
    expect(malformed.hero?.slides[0]?.ctaTarget).toEqual({ type: "anchor" });
  });

  test("completely malformed content (wrong type) never throws — treated as empty", () => {
    expect(() => buildHomepageView(sections({ hero: { content: "not an object" as never } }))).not.toThrow();
    expect(buildHomepageView(sections({ hero: { content: "not an object" as never } })).hero).toBeNull();
  });
});

describe("hero carousel slides", () => {
  const slide = (overrides: Record<string, unknown> = {}) => ({
    id: "s1",
    isActive: true,
    media: null,
    eyebrow: "",
    title: "Judul",
    subtitle: "Sub",
    ctaLabel: "Lihat",
    ctaTarget: { type: "anchor" },
    textTone: "light",
    textPosition: "center",
    ...overrides,
  });

  test("reads active slides in order, skipping inactive ones", () => {
    const view = buildHomepageView(
      sections({ hero: { content: { headline: "legacy", slides: [slide({ id: "a" }), slide({ id: "b", isActive: false }), slide({ id: "d" })] } } }),
    );
    expect(view.hero?.slides.map((item) => item.id)).toEqual(["a", "d"]);
    expect(view.hero?.slides[0]).toMatchObject({ textTone: "light", textPosition: "center", subtitle: "Sub" });
  });

  test("slides after the first may have no text: an all-empty one keeps its media and button, one with nothing at all is skipped", () => {
    const empty = { eyebrow: "", title: "", subtitle: "", ctaLabel: "" };
    const image = { storageKey: "content/x", altText: "Foto", width: 10, height: 10, mobileStorageKey: null, mobileWidth: null, mobileHeight: null };
    const view = buildHomepageView(
      sections({
        hero: {
          content: {
            slides: [
              slide({ id: "a" }),
              slide({ id: "textless-image", ...empty, media: { kind: "image", image } }),
              slide({ id: "button-only", ...empty, ctaLabel: "Lihat" }),
              slide({ id: "nothing", ...empty }),
            ],
          },
        },
      }),
    );
    expect(view.hero?.slides.map((item) => item.id)).toEqual(["a", "textless-image", "button-only"]);
    expect(view.hero?.slides[1]).toMatchObject({ eyebrow: "", title: "", subtitle: "", ctaLabel: "" });
  });

  test("the first slide needs no headline either: it is kept for its media and button", () => {
    const view = buildHomepageView(sections({ hero: { content: { slides: [slide({ id: "a", title: "" }), slide({ id: "b" })] } } }));
    expect(view.hero?.slides.map((item) => item.id)).toEqual(["a", "b"]);
    expect(view.hero?.slides[0]?.title).toBe("");
  });

  test("text colour maps black/white, and anything else (or nothing) is default", () => {
    const colors = (values: unknown[]) =>
      buildHomepageView(sections({ hero: { content: { slides: values.map((textColor, n) => slide({ id: `c${n}`, ...(textColor === undefined ? {} : { textColor }) })) } } })).hero?.slides.map((item) => item.textColor);
    expect(colors(["white", "black", "default", "red", undefined])).toEqual(["white", "black", "default", "default", "default"]);
  });

  test("an unsafe path target falls back to the page anchor", () => {
    for (const path of ["//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)"]) {
      const view = buildHomepageView(sections({ hero: { content: { slides: [slide({ ctaTarget: { type: "path", path } })] } } }));
      expect(view.hero?.slides[0]?.ctaTarget).toEqual({ type: "anchor" });
    }
    const ok = buildHomepageView(sections({ hero: { content: { slides: [slide({ ctaTarget: { type: "path", path: "/products/cyra?color=x" } })] } } }));
    expect(ok.hero?.slides[0]?.ctaTarget).toEqual({ type: "path", path: "/products/cyra?color=x" });
  });

  test("a video slide keeps its video id; a hero whose slides are all inactive is not rendered", () => {
    const view = buildHomepageView(
      sections({ hero: { content: { slides: [slide({ media: { kind: "video", videoId: "v1", altText: "Model" } })] } } }),
    );
    expect(view.hero?.slides[0]).toMatchObject({ video: { videoId: "v1", altText: "Model" }, image: null });
    expect(buildHomepageView(sections({ hero: { content: { slides: [slide({ isActive: false })] } } })).hero).toBeNull();
  });

  test("a pre-carousel hero (no slides key) renders as one slide, as it looked", () => {
    const view = buildHomepageView(sections({}));
    expect(view.hero?.slides).toHaveLength(1);
    expect(view.hero?.slides[0]).toMatchObject({ title: "Graceful in every thread", eyebrow: "Koleksi", textTone: "dark", textPosition: "left" });
  });
});

describe("homepage Video section", () => {
  const V1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const V2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const item = (videoId: string, overrides: Record<string, unknown> = {}) => ({ videoId, description: "Model berputar", linkedProductId: null, ...overrides });

  test("maps title, subtitle and up to 3 clips in order, with an optional linked product", () => {
    const view = buildHomepageView(
      sections({ video: { content: { title: " Lihat gerakannya ", subtitle: "Bahan jatuh", videos: [item(V1, { linkedProductId: "p7" }), item(V2)] } } }),
    );
    expect(view.homeVideo).toEqual({
      title: "Lihat gerakannya",
      subtitle: "Bahan jatuh",
      videos: [
        { videoId: V1, description: "Model berputar", linkedProduct: { productId: "p7", fabricColorId: null } },
        { videoId: V2, description: "Model berputar", linkedProduct: null },
      ],
    });
  });

  test("title and subtitle are optional", () => {
    const view = buildHomepageView(sections({ video: { content: { videos: [item(V1)] } } }));
    expect(view.homeVideo).toMatchObject({ title: "", subtitle: "", videos: [{ videoId: V1 }] });
  });

  test("hidden, never published, empty or malformed content is not rendered", () => {
    expect(buildHomepageView(sections({ video: { isVisible: false, content: { videos: [item(V1)] } } })).homeVideo).toBeNull();
    expect(buildHomepageView(sections({ video: { content: null } })).homeVideo).toBeNull();
    expect(buildHomepageView(sections({ video: { content: {} } })).homeVideo).toBeNull();
    expect(buildHomepageView(sections({ video: { content: { videos: "x" } } })).homeVideo).toBeNull();
    // The previous release's sections only (no `video` row at all).
    expect(buildHomepageView(sections({}).filter((section) => section.key !== "video")).homeVideo).toBeNull();
  });

  test("a clip without an id or a description, or a duplicate, is skipped; more than 3 are cut to 3", () => {
    const V3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
    const V4 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
    const view = buildHomepageView(
      sections({ video: { content: { videos: [item(V1), item(""), item(V2, { description: "  " }), item(V1), item(V2), item(V3), item(V4)] } } }),
    );
    expect(view.homeVideo?.videos.map((video) => video.videoId)).toEqual([V1, V2, V3]);
  });
});
