import { describe, expect, test } from "vitest";
import type { ContentImageView } from "./homepage-view";
import { buildFeatureBlockPicture } from "./feature-block-picture";

const BASE = "https://img.example";
// The real prod case: a wide 1560x599 desktop image, uploaded before retina variants (base sizes).
const WIDE: ContentImageView = {
  storageKey: "content/feature/a",
  altText: "Outer dress",
  mobileStorageKey: null,
  width: 1560,
  height: 599,
  mobileWidth: null,
  mobileHeight: null,
  sizes: null,
  mobileSizes: null,
};

describe("buildFeatureBlockPicture", () => {
  test("without a phone image: one <img> at every width, real-pixel srcset, cover sizes for the 600px box (today's behaviour)", () => {
    const picture = buildFeatureBlockPicture(BASE, WIDE);
    expect(picture.source).toBeNull();
    expect(picture.img).toEqual({
      src: `${BASE}/content/feature/a/1600.webp`,
      // 400/800/1600 cap the long edge: real widths 400, 800, 1560.
      srcSet: `${BASE}/content/feature/a/400.webp 400w, ${BASE}/content/feature/a/800.webp 800w, ${BASE}/content/feature/a/1600.webp 1560w`,
      // object-cover in a 600px-tall box renders this 2.6:1 image 1562.6px wide on a phone.
      sizes: "max(100vw, 1562.6px)",
      width: 1560,
      height: 599,
    });
  });

  test("with a phone image: desktop <source> from md, the phone image as the <img>, each with its own real widths and sizes", () => {
    const picture = buildFeatureBlockPicture(BASE, {
      ...WIDE,
      sizes: [400, 800, 1600, 2400],
      width: 3000,
      height: 1152,
      mobileStorageKey: "content/feature/a-m",
      mobileWidth: 1500,
      mobileHeight: 2000,
      mobileSizes: [400, 800, 1600],
    });
    expect(picture.source).toEqual({
      media: "(min-width: 768px)",
      srcSet: `${BASE}/content/feature/a/400.webp 400w, ${BASE}/content/feature/a/800.webp 800w, ${BASE}/content/feature/a/1600.webp 1600w, ${BASE}/content/feature/a/2400.webp 2400w`,
      sizes: "max(100vw, 1562.5px)",
    });
    expect(picture.img).toEqual({
      src: `${BASE}/content/feature/a-m/1600.webp`,
      // Portrait 1500x2000: the long edge is the height, so 400/800/1600 are 300/600/1200 px wide.
      srcSet: `${BASE}/content/feature/a-m/400.webp 300w, ${BASE}/content/feature/a-m/800.webp 600w, ${BASE}/content/feature/a-m/1600.webp 1200w`,
      sizes: "max(100vw, 450px)",
      width: 1500,
      height: 2000,
    });
  });

  test("a phone image of unknown size still gets a valid srcset with nominal widths", () => {
    const picture = buildFeatureBlockPicture(BASE, { ...WIDE, mobileStorageKey: "m", mobileWidth: null, mobileHeight: null });
    expect(picture.img.srcSet).toBe(`${BASE}/m/400.webp 400w, ${BASE}/m/800.webp 800w, ${BASE}/m/1600.webp 1600w`);
    expect(picture.img.sizes).toBe("100vw");
  });
});
