import { describe, expect, test } from "vitest";
import { buildContentImageSrcSet, buildCoverSizes, contentVariantWidth, resolveContentImageSizes } from "./public-url";

const base = "https://cdn.example.test";

describe("resolveContentImageSizes", () => {
  test("absent list = the three base sizes (image predates retina variants)", () => {
    expect(resolveContentImageSizes(undefined)).toEqual([400, 800, 1600]);
    expect(resolveContentImageSizes(null)).toEqual([400, 800, 1600]);
  });
  test("keeps only known sizes, ascending", () => {
    expect(resolveContentImageSizes([3200, 99, 400, 2400, 800, 1600])).toEqual([400, 800, 1600, 2400, 3200]);
  });
  test("a list with nothing usable falls back to the base sizes", () => {
    expect(resolveContentImageSizes([7])).toEqual([400, 800, 1600]);
  });
});

describe("contentVariantWidth", () => {
  test("landscape: the variant name is its width", () => {
    expect(contentVariantWidth(1600, 4000, 2000)).toBe(1600);
  });
  test("portrait: the long edge is capped, so the width is smaller than the name", () => {
    expect(contentVariantWidth(1600, 1200, 1600)).toBe(1200);
    expect(contentVariantWidth(2400, 3000, 4000)).toBe(1800);
  });
  test("never larger than the original", () => {
    expect(contentVariantWidth(1600, 1000, 700)).toBe(1000);
  });
  test("unknown dimensions fall back to the nominal size", () => {
    expect(contentVariantWidth(800, null, null)).toBe(800);
  });
});

describe("buildContentImageSrcSet", () => {
  test("lists only existing variants with real pixel widths", () => {
    expect(buildContentImageSrcSet(base, "k", { width: 4000, height: 2000, sizes: [400, 800, 1600, 2400, 3200] })).toBe(
      `${base}/k/400.webp 400w, ${base}/k/800.webp 800w, ${base}/k/1600.webp 1600w, ${base}/k/2400.webp 2400w, ${base}/k/3200.webp 3200w`,
    );
  });
  test("an image whose original only reached 2400 has no 3200 candidate", () => {
    const set = buildContentImageSrcSet(base, "k", { width: 2400, height: 1600, sizes: [400, 800, 1600, 2400] });
    expect(set).toContain("2400w");
    expect(set).not.toContain("3200");
  });
  test("variants that collapse to the same width (small original) are listed once", () => {
    expect(buildContentImageSrcSet(base, "k", { width: 700, height: 500, sizes: [400, 800, 1600] })).toBe(
      `${base}/k/400.webp 400w, ${base}/k/800.webp 700w`,
    );
  });
  test("legacy image (no sizes) is the three base widths", () => {
    expect(buildContentImageSrcSet(base, "k", { width: 4000, height: 2000, sizes: undefined })).not.toContain("2400");
  });
});

describe("buildCoverSizes", () => {
  test("a wide photo in a short box is just the viewport width", () => {
    expect(buildCoverSizes(2, { value: 600, unit: "px" })).toBe("max(100vw, 1200px)");
  });
  test("a portrait photo scales by the box height", () => {
    expect(buildCoverSizes(0.75, { value: 620, unit: "px" })).toBe("max(100vw, 465px)");
  });
  test("viewport-relative heights keep their unit", () => {
    expect(buildCoverSizes(1.5, { value: 85, unit: "vh" })).toBe("max(100vw, 127.5vh)");
  });
  test("unknown aspect ratio degrades to 100vw", () => {
    expect(buildCoverSizes(null, { value: 600, unit: "px" })).toBe("100vw");
    expect(buildCoverSizes(0, { value: 600, unit: "px" })).toBe("100vw");
  });
});
