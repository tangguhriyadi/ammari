import { describe, expect, test } from "vitest";
import { BLOG_SLUG_MAX_LENGTH, blogDisplayTitle, blogPageTitle, isBlogPostLive, isValidBlogSlug, parseBlogCoverImage, stripSiteNameSuffix } from "../src/blog/rules";

describe("isValidBlogSlug", () => {
  test("accepts lowercase words joined by single hyphens, 3-80 characters", () => {
    for (const slug of ["abc", "tips-memilih-gamis", "gamis-2026", "a".repeat(BLOG_SLUG_MAX_LENGTH)]) expect(isValidBlogSlug(slug)).toBe(true);
  });

  test("rejects uppercase, double/edge hyphens, other characters and bad lengths", () => {
    for (const slug of ["ab", "a".repeat(BLOG_SLUG_MAX_LENGTH + 1), "Tips", "tips--gamis", "-tips", "tips-", "tips gamis", "tips_gamis", "syar'i", "gamis/abaya", "é-gamis", ""]) {
      expect(isValidBlogSlug(slug)).toBe(false);
    }
  });
});

describe("isBlogPostLive", () => {
  test("live from published_at on, inclusive", () => {
    const at = new Date("2026-12-25T03:00:00Z");
    expect(isBlogPostLive(at, new Date("2026-12-25T02:59:59.999Z"))).toBe(false);
    expect(isBlogPostLive(at, at)).toBe(true);
    expect(isBlogPostLive(at, new Date("2026-12-25T03:00:00.001Z"))).toBe(true);
  });
});

describe("parseBlogCoverImage", () => {
  const base = { storageKey: "content/blog/a/b", altText: "Gamis", width: 1600, height: 900, mobileStorageKey: null, mobileWidth: null, mobileHeight: null };

  test("accepts the ContentImage shape, with or without a mobile crop and sizes", () => {
    expect(parseBlogCoverImage(base)).toEqual(base);
    const full = { ...base, mobileStorageKey: "content/blog/a/c", mobileWidth: 750, mobileHeight: 1000, sizes: [400, 800, 1600], mobileSizes: [400, 750] };
    expect(parseBlogCoverImage(full)).toEqual(full);
    // Absent mobile fields read as "no crop".
    expect(parseBlogCoverImage({ storageKey: "k", altText: "a", width: 1, height: 1 })).toEqual({ ...base, storageKey: "k", altText: "a", width: 1, height: 1 });
  });

  test("anything malformed is null, never a partial object", () => {
    for (const value of [
      null,
      undefined,
      "x",
      [],
      { ...base, storageKey: "" },
      { ...base, altText: "  " },
      { ...base, width: 0 },
      { ...base, height: 1.5 },
      { ...base, mobileStorageKey: "k" },
      { ...base, mobileStorageKey: "k", mobileWidth: 750, mobileHeight: null },
      { ...base, sizes: [400, "800"] },
      { ...base, sizes: "400" },
      { ...base, sizes: [] },
      { ...base, mobileSizes: [0] },
      { ...base, width: Number.NaN },
      { ...base, width: Number.POSITIVE_INFINITY },
      { ...base, width: -1600 },
      { ...base, mobileStorageKey: "" },
      { ...base, mobileStorageKey: "  " },
      { ...base, mobileStorageKey: "content/blog/a/c", mobileWidth: "750", mobileHeight: 1000 },
      { ...base, storageKey: "../products/a" },
      { ...base, storageKey: "https://evil.example/x" },
      { ...base, storageKey: "/content/blog/a/b" },
      { ...base, storageKey: "content/blog/a/b/" },
      { ...base, storageKey: "content//b" },
      { ...base, storageKey: "Content/Blog/A" },
      { ...base, storageKey: "content/blog/a b" },
      42,
    ]) {
      expect(parseBlogCoverImage(value)).toBeNull();
    }
  });

  test("trims the alt text; accepts the environment key prefix", () => {
    expect(parseBlogCoverImage({ ...base, altText: "  Gamis  " })?.altText).toBe("Gamis");
    expect(parseBlogCoverImage({ ...base, storageKey: "dev/content/blog/a_1/b-2" })?.storageKey).toBe("dev/content/blog/a_1/b-2");
  });

  test("drops unknown keys", () => {
    expect(parseBlogCoverImage({ ...base, src: "https://evil.example/x.png" })).toEqual(base);
  });
});

describe("site name suffix", () => {
  test("strips a trailing | Ammari in any spacing or case, repeated too", () => {
    for (const title of ["Gamis Syar'i | Ammari", "Gamis Syar'i|Ammari", "Gamis Syar'i  |  AMMARI  ", "Gamis Syar'i | ammari | Ammari", "Gamis Syar'i \uFF5C Ammari"]) {
      expect(stripSiteNameSuffix(title)).toBe("Gamis Syar'i");
    }
  });

  test("leaves Ammari inside the title and non-pipe separators alone", () => {
    expect(stripSiteNameSuffix("Catatan Ammari untuk Ibu")).toBe("Catatan Ammari untuk Ibu");
    expect(stripSiteNameSuffix("Gamis - Ammari")).toBe("Gamis - Ammari");
    expect(stripSiteNameSuffix("Ammari | Gamis")).toBe("Ammari | Gamis");
  });

  test("the page title never doubles the suffix", () => {
    expect(blogPageTitle("Gamis Syar'i | Ammari", "Judul")).toBe("Gamis Syar'i | Ammari");
    expect(blogPageTitle(null, "Judul | ammari")).toBe("Judul | Ammari");
    expect(blogPageTitle(null, "Judul")).toBe("Judul | Ammari");
  });

  test("a SEO title that is only the suffix falls back to the post title", () => {
    expect(blogDisplayTitle("| Ammari", "Judul Artikel")).toBe("Judul Artikel");
    expect(blogDisplayTitle("", "Judul Artikel")).toBe("Judul Artikel");
  });
});
