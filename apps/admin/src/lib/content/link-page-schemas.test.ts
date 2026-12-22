import { describe, expect, test } from "vitest";
import { buildDefaultLinkButtons, linkPageButtonSchema, linkPageContentSchema, LINK_PAGE_MAX_BUTTONS } from "./link-page-schemas";
import { linkPageHasUnpublishedChanges } from "./link-page-types";

function button(overrides: Record<string, unknown> = {}) {
  return { id: "a", label: "Shopee", url: "https://shopee.co.id/ammari", isVisible: true, ...overrides };
}

describe("link page URL rules", () => {
  test.each(["https://shopee.co.id/ammari", "https://www.instagram.com/ammari?igsh=1", "/", "/products/cyra", "/products?x=1#a"])("accepts %s", (url) => {
    expect(linkPageButtonSchema.safeParse(button({ url })).success).toBe(true);
  });

  test.each([
    "http://shopee.co.id/ammari",
    "javascript:alert(1)",
    "data:text/html,x",
    "//evil.example",
    "/\\evil.example",
    "https://user:pw@shopee.co.id/",
    "https://localhost",
    "ftp://x.example/",
    "shopee.co.id/ammari",
    "/with space",
    "",
    "https://" + "a".repeat(300) + ".id",
  ])("refuses %s", (url) => {
    expect(linkPageButtonSchema.safeParse(button({ url })).success).toBe(false);
  });

  test("trims the URL and the label, and needs a label", () => {
    const parsed = linkPageButtonSchema.parse(button({ label: "  Shopee ", url: " /products " }));
    expect(parsed.label).toBe("Shopee");
    expect(parsed.url).toBe("/products");
    expect(linkPageButtonSchema.safeParse(button({ label: "  " })).success).toBe(false);
  });
});

describe("link page content", () => {
  test("allows up to 12 buttons and refuses a 13th", () => {
    const make = (count: number) => ({ buttons: Array.from({ length: count }, (_, index) => button({ id: `b${index}` })) });
    expect(LINK_PAGE_MAX_BUTTONS).toBe(12);
    expect(linkPageContentSchema.safeParse(make(12)).success).toBe(true);
    const tooMany = linkPageContentSchema.safeParse(make(13));
    expect(tooMany.success).toBe(false);
    expect(tooMany.error?.issues[0]?.message).toBe("Maksimal 12 tombol.");
  });

  test("allows an empty list and refuses duplicate ids", () => {
    expect(linkPageContentSchema.safeParse({ buttons: [] }).success).toBe(true);
    expect(linkPageContentSchema.safeParse({ buttons: [button(), button()] }).success).toBe(false);
  });
});

describe("never-saved defaults", () => {
  test("shop first, then Shopee, TikTok Shop and Instagram from the store settings", () => {
    const buttons = buildDefaultLinkButtons({
      shopee: "https://shopee.co.id/ammari",
      tiktok: "https://www.tiktok.com/@ammari",
      instagram: "https://www.instagram.com/ammari",
    });
    expect(buttons.map((b) => [b.label, b.url, b.isVisible])).toEqual([
      ["Belanja di Website", "/", true],
      ["Shopee", "https://shopee.co.id/ammari", true],
      ["TikTok Shop", "https://www.tiktok.com/@ammari", true],
      ["Instagram", "https://www.instagram.com/ammari", true],
    ]);
    expect(linkPageContentSchema.safeParse({ buttons }).success).toBe(true);
  });

  test("skips empty social URLs", () => {
    const buttons = buildDefaultLinkButtons({ shopee: null, tiktok: "  ", instagram: "https://www.instagram.com/ammari" });
    expect(buttons.map((b) => b.label)).toEqual(["Belanja di Website", "Instagram"]);
    expect(buildDefaultLinkButtons({ shopee: null, tiktok: null, instagram: null }).map((b) => b.label)).toEqual(["Belanja di Website"]);
  });
});

describe("unpublished changes", () => {
  test("a never-saved draft has nothing to publish; a saved one differs until published", () => {
    expect(linkPageHasUnpublishedChanges(null, null)).toBe(false);
    expect(linkPageHasUnpublishedChanges([button()], null)).toBe(true);
    expect(linkPageHasUnpublishedChanges([button()], [button()])).toBe(false);
    expect(linkPageHasUnpublishedChanges([button({ label: "X" })], [button()])).toBe(true);
  });
});
