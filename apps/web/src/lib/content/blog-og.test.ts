import { describe, expect, test } from "vitest";
import type { BlogCoverImage } from "@ammari/db/blog-rules";
import { resolveBlogOgImage, type BlogOgImage } from "./blog-og";

const BASE = "https://img.ammari.id";
const POST_ID = "11111111-1111-4111-8111-111111111111";
const IMAGE_ID = "22222222-2222-4222-8222-222222222222";
const KEY = `content/blog/${POST_ID}/${IMAGE_ID}`;
const FALLBACK: BlogOgImage = { url: "https://ammari.id/site.jpg", width: 1200, height: 630, alt: "Ammari", type: "image/jpeg" };

function cover(overrides: Partial<BlogCoverImage> = {}): BlogCoverImage {
  return { storageKey: KEY, altText: "Gamis di taman", width: 1600, height: 900, sizes: null, mobileStorageKey: null, mobileWidth: null, mobileHeight: null, mobileSizes: null, ...overrides } as BlogCoverImage;
}

describe("resolveBlogOgImage", () => {
  test("the generated 1200x630 JPEG wins", () => {
    expect(resolveBlogOgImage({ ogImageKey: `${KEY}/og.jpg`, coverImage: cover() }, BASE, "", FALLBACK)).toEqual({
      url: `${BASE}/${KEY}/og.jpg`,
      width: 1200,
      height: 630,
      alt: "Gamis di taman",
      type: "image/jpeg",
    });
  });

  test("no JPEG yet: the 1600 cover with its real dimensions", () => {
    expect(resolveBlogOgImage({ ogImageKey: null, coverImage: cover({ width: 3200, height: 1800 }) }, BASE, "", FALLBACK)).toMatchObject({
      url: `${BASE}/${KEY}/1600.webp`,
      width: 1600,
      height: 900,
      type: "image/webp",
    });
    // Never enlarged.
    expect(resolveBlogOgImage({ ogImageKey: null, coverImage: cover({ width: 1200, height: 600 }) }, BASE, "", FALLBACK)).toMatchObject({ width: 1200, height: 600 });
  });

  test("a JPEG key that is not the cover's own falls back to the cover, never to a foreign URL", () => {
    const result = resolveBlogOgImage({ ogImageKey: "content/blog/other/other/og.jpg", coverImage: cover() }, BASE, "", FALLBACK);
    expect(result.url).toBe(`${BASE}/${KEY}/1600.webp`);
  });

  test("no cover: the site image", () => {
    expect(resolveBlogOgImage({ ogImageKey: `${KEY}/og.jpg`, coverImage: null }, BASE, "", FALLBACK)).toBe(FALLBACK);
  });

  test("a cover from another deploy's prefix: the site image", () => {
    expect(resolveBlogOgImage({ ogImageKey: `${KEY}/og.jpg`, coverImage: cover() }, BASE, "dev/", FALLBACK)).toBe(FALLBACK);
    expect(
      resolveBlogOgImage({ ogImageKey: `dev/${KEY}/og.jpg`, coverImage: cover({ storageKey: `dev/${KEY}` }) }, BASE, "dev/", FALLBACK).url,
    ).toBe(`${BASE}/dev/${KEY}/og.jpg`);
  });
});
