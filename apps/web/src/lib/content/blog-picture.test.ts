import { describe, expect, test } from "vitest";
import type { BlogCoverImage } from "@ammari/db/blog-rules";
import { buildBlogCoverPicture, hasBlogMobileCover } from "./blog-picture";

const POST = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
const KEY = `content/blog/${POST}/5d2c8e4a-7b6f-4e1a-8c3d-9f0a1b2c3d4e`;
const MOBILE_KEY = `content/blog/${POST}/6e3d9f5b-8c7a-4f2b-9d4e-0a1b2c3d4e5f`;
const BASE = "https://cdn.test";

const cover = (overrides: Partial<BlogCoverImage> = {}): BlogCoverImage => ({
  storageKey: KEY,
  altText: "Gamis hitam",
  width: 1200,
  height: 675,
  mobileStorageKey: null,
  mobileWidth: null,
  mobileHeight: null,
  sizes: [400, 800, 1600],
  ...overrides,
});

describe("buildBlogCoverPicture", () => {
  test("one image for every width: real widths in the srcset, the 1600 file as src", () => {
    const picture = buildBlogCoverPicture(BASE, cover(), "post", "")!;
    expect(picture.source).toBeNull();
    expect(picture.img.src).toBe(`${BASE}/${KEY}/1600.webp`);
    // A 1200px original: the "1600" file is 1200 wide, and it is described as such.
    expect(picture.img.srcSet).toBe(`${BASE}/${KEY}/400.webp 400w, ${BASE}/${KEY}/800.webp 800w, ${BASE}/${KEY}/1600.webp 1200w`);
    expect([picture.img.width, picture.img.height]).toEqual([1200, 675]);
  });

  test("a phone crop takes over below md through a <source>", () => {
    const withMobile = cover({ mobileStorageKey: MOBILE_KEY, mobileWidth: 750, mobileHeight: 1000, mobileSizes: [400, 800] });
    const picture = buildBlogCoverPicture(BASE, withMobile, "post", "")!;
    expect(picture.source?.media).toBe("(min-width: 768px)");
    expect(picture.source?.srcSet).toContain(`${BASE}/${KEY}/400.webp`);
    expect(picture.img.src).toBe(`${BASE}/${MOBILE_KEY}/1600.webp`);
    // Portrait 750x1000: the 400-named file is 300 wide, the 800-named one is the 750 original.
    expect(picture.img.srcSet).toBe(`${BASE}/${MOBILE_KEY}/400.webp 300w, ${BASE}/${MOBILE_KEY}/800.webp 600w`);
    expect(hasBlogMobileCover(withMobile, "")).toBe(true);
  });

  test("a grid card always uses the desktop image (a portrait crop would be cut hard in a 4:3 box)", () => {
    const withMobile = cover({ mobileStorageKey: MOBILE_KEY, mobileWidth: 750, mobileHeight: 1000 });
    const picture = buildBlogCoverPicture(BASE, withMobile, "card", "")!;
    expect(picture.source).toBeNull();
    expect(picture.img.src).toBe(`${BASE}/${KEY}/1600.webp`);
  });

  test("a cover from another deploy's prefix renders nothing, and so does a foreign phone crop's source", () => {
    expect(buildBlogCoverPicture(BASE, cover({ storageKey: `dev/${KEY}` }), "post", "")).toBeNull();
    expect(buildBlogCoverPicture(BASE, cover(), "post", "dev/")).toBeNull();
    const foreignMobile = cover({ mobileStorageKey: `dev/${MOBILE_KEY}`, mobileWidth: 750, mobileHeight: 1000 });
    expect(hasBlogMobileCover(foreignMobile, "")).toBe(false);
    // The desktop image still shows; the foreign phone crop is ignored.
    expect(buildBlogCoverPicture(BASE, foreignMobile, "post", "")?.source).toBeNull();
  });

  test("sizes differ by where it is shown", () => {
    expect(buildBlogCoverPicture(BASE, cover(), "card", "")!.img.sizes).toContain("33vw");
    expect(buildBlogCoverPicture(BASE, cover(), "post", "")!.img.sizes).toContain("1360px");
  });
});
