import { describe, expect, test } from "vitest";
import { normalizeSocialProfileUrl } from "@ammari/db/storefront-settings";
import { buildSameAs } from "./same-as";

describe("normalizeSocialProfileUrl", () => {
  test("accepts the owner's real profile URLs unchanged", () => {
    expect(normalizeSocialProfileUrl("tiktok", "https://www.tiktok.com/@ammari.id")).toBe("https://www.tiktok.com/@ammari.id");
    expect(normalizeSocialProfileUrl("instagram", "https://www.instagram.com/ammari.id")).toBe("https://www.instagram.com/ammari.id");
    expect(normalizeSocialProfileUrl("shopee", "https://shopee.co.id/ammari.id")).toBe("https://shopee.co.id/ammari.id");
    expect(normalizeSocialProfileUrl("facebook", "https://www.facebook.com/ammari.id")).toBe("https://www.facebook.com/ammari.id");
    expect(normalizeSocialProfileUrl("youtube", "https://www.youtube.com/@ammari")).toBe("https://www.youtube.com/@ammari");
  });

  test("drops share-tracking query, fragment and trailing slash; trims; lowercases the host", () => {
    expect(normalizeSocialProfileUrl("instagram", "  https://Instagram.com/ammari.id/?igsh=abc#top ")).toBe("https://instagram.com/ammari.id");
  });

  test("https only", () => {
    expect(normalizeSocialProfileUrl("instagram", "http://www.instagram.com/ammari.id")).toBeNull();
    expect(normalizeSocialProfileUrl("instagram", "javascript:alert(1)")).toBeNull();
    expect(normalizeSocialProfileUrl("instagram", "www.instagram.com/ammari.id")).toBeNull();
  });

  test("the host must be exactly that platform's own", () => {
    expect(normalizeSocialProfileUrl("instagram", "https://www.tiktok.com/@ammari.id")).toBeNull();
    expect(normalizeSocialProfileUrl("tiktok", "https://tiktok.com.evil.example/@ammari.id")).toBeNull();
    expect(normalizeSocialProfileUrl("tiktok", "https://eviltiktok.com/@ammari.id")).toBeNull();
    expect(normalizeSocialProfileUrl("shopee", "https://shopee.com/ammari.id")).toBeNull();
  });

  test("no credentials, no port, a profile path (TikTok's starts with @)", () => {
    expect(normalizeSocialProfileUrl("instagram", "https://user:pw@www.instagram.com/ammari.id")).toBeNull();
    expect(normalizeSocialProfileUrl("instagram", "https://www.instagram.com:8443/ammari.id")).toBeNull();
    expect(normalizeSocialProfileUrl("instagram", "https://www.instagram.com/")).toBeNull();
    expect(normalizeSocialProfileUrl("tiktok", "https://www.tiktok.com/ammari.id")).toBeNull();
    expect(normalizeSocialProfileUrl("tiktok", `https://www.tiktok.com/@${"a".repeat(200)}`)).toBeNull();
  });
});

describe("buildSameAs", () => {
  test("non-empty, valid links in platform order; an invalid stored value is skipped", () => {
    expect(
      buildSameAs({
        tiktok: "https://www.tiktok.com/@ammari.id",
        instagram: "https://www.instagram.com/ammari.id",
        shopee: "https://shopee.co.id/ammari.id",
        facebook: null,
        youtube: "https://evil.example/@ammari",
      }),
    ).toEqual(["https://www.tiktok.com/@ammari.id", "https://www.instagram.com/ammari.id", "https://shopee.co.id/ammari.id"]);
    expect(buildSameAs({ tiktok: null, instagram: null, shopee: null, facebook: null, youtube: null })).toEqual([]);
  });
});
