import { describe, expect, test } from "vitest";
import { parseStoredLinkButtons, resolveLinkPageHref } from "../src/storefront/link-page";

describe("resolveLinkPageHref", () => {
  const origin = "https://ammari.example";
  test("own-domain paths and absolute URLs (with or without www) get utm_medium=linkinbio and stay in the tab", () => {
    expect(resolveLinkPageHref("/", origin)).toEqual({ href: "/?utm_medium=linkinbio", external: false });
    expect(resolveLinkPageHref("/p?x=1#a", origin).href).toBe("/p?x=1&utm_medium=linkinbio#a");
    expect(resolveLinkPageHref("https://www.ammari.example/p", origin)).toEqual({ href: "/p?utm_medium=linkinbio", external: false });
    // Only the medium is set: a utm_source/utm_campaign typed into the button stays; a typed medium is replaced.
    expect(resolveLinkPageHref("/p?utm_source=wa&utm_campaign=ramadan", origin).href).toBe("/p?utm_source=wa&utm_campaign=ramadan&utm_medium=linkinbio");
    expect(resolveLinkPageHref("/p?utm_medium=social", origin).href).toBe("/p?utm_medium=linkinbio");
  });
  test("other hosts (including look-alikes) are untouched and external", () => {
    expect(resolveLinkPageHref("https://shopee.co.id/a?b=1", origin)).toEqual({ href: "https://shopee.co.id/a?b=1", external: true });
    expect(resolveLinkPageHref("https://ammari.example.evil.com/", origin).external).toBe(true);
  });
});

describe("parseStoredLinkButtons", () => {
  test("null for non-arrays; drops malformed and unsafe entries; caps at 12", () => {
    expect(parseStoredLinkButtons(null)).toBeNull();
    expect(parseStoredLinkButtons({})).toBeNull();
    expect(
      parseStoredLinkButtons([
        { id: "a", label: "A", url: "/", isVisible: true },
        { id: "b", label: "B", url: "javascript:1", isVisible: true },
        { id: "c", label: "", url: "/", isVisible: true },
        { id: "d", label: "D", url: "/", isVisible: "yes" },
        "x",
      ]),
    ).toEqual([{ id: "a", label: "A", url: "/", isVisible: true }]);
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `i${i}`, label: "L", url: "/", isVisible: true }));
    expect(parseStoredLinkButtons(many)).toHaveLength(12);
  });
});
