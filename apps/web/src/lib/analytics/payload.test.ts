import { describe, expect, test } from "vitest";
import { parseBeaconPayload } from "./payload";

// docs/plans/visitor-analytics.md §3.2 step 6: a strict schema, no free-form data. Own-site
// referrers are internal navigation and dropped.

const OWN = ["ammari.id", "www.ammari.id"];
const PRODUCT = "0b3c7e0e-8d0f-4e5e-9a31-6c2a8f1d2b44";
const parse = (body: unknown) => parseBeaconPayload(typeof body === "string" ? body : JSON.stringify(body), OWN);

describe("parseBeaconPayload", () => {
  test("a page view with an external referrer and UTM values", () => {
    expect(parse({ e: "pv", p: "/", r: "https://l.instagram.com/?u=x", q: { utm_source: " IG ", utm_medium: "LinkInBio", utm_campaign: "Ramadan 2027" } })).toEqual({
      ok: true,
      event: { eventType: "page_view", path: "/", productId: null, referrerHost: "l.instagram.com", utmSource: "ig", utmMedium: "linkinbio", utmCampaign: "ramadan 2027" },
    });
  });

  test("the four event types; a product id only (and always) on view_item and add_to_cart", () => {
    expect(parse({ e: "vi", p: "/products/gamis-a", i: PRODUCT })).toMatchObject({ ok: true, event: { eventType: "view_item", productId: PRODUCT } });
    expect(parse({ e: "atc", p: "/products/gamis-a", i: PRODUCT.toUpperCase() })).toMatchObject({ ok: true, event: { eventType: "add_to_cart", productId: PRODUCT } });
    expect(parse({ e: "bc", p: "/checkout" })).toMatchObject({ ok: true, event: { eventType: "begin_checkout", productId: null } });
    expect(parse({ e: "vi", p: "/products/gamis-a" }).ok).toBe(false);
    expect(parse({ e: "pv", p: "/", i: PRODUCT }).ok).toBe(false);
    expect(parse({ e: "vi", p: "/products/a", i: "not-a-uuid" }).ok).toBe(false);
  });

  test("own-site and unusable referrers are dropped, not refused", () => {
    expect(parse({ e: "pv", p: "/", r: "https://ammari.id/links" })).toMatchObject({ ok: true, event: { referrerHost: null } });
    expect(parse({ e: "pv", p: "/", r: "https://WWW.Ammari.id/" })).toMatchObject({ ok: true, event: { referrerHost: null } });
    expect(parse({ e: "pv", p: "/", r: "not a url" })).toMatchObject({ ok: true, event: { referrerHost: null } });
    expect(parse({ e: "pv", p: "/", r: "javascript:alert(1)" })).toMatchObject({ ok: true, event: { referrerHost: null } });
    expect(parse({ e: "pv", p: "/", r: "https://www.google.com:443/search?q=gamis" })).toMatchObject({ ok: true, event: { referrerHost: "www.google.com" } });
    expect(parse({ e: "pv", p: "/", r: "android-app://com.instagram.android/" })).toMatchObject({ ok: true, event: { referrerHost: "com.instagram.android" } });
  });

  test("empty UTM values are absent", () => {
    expect(parse({ e: "pv", p: "/", q: { utm_source: "  " } })).toMatchObject({ ok: true, event: { utmSource: null, utmMedium: null, utmCampaign: null } });
  });

  test("refuses unknown keys, unknown events, other query params and non-JSON", () => {
    expect(parse({ e: "pv", p: "/", x: 1 }).ok).toBe(false);
    expect(parse({ e: "purchase", p: "/" }).ok).toBe(false);
    expect(parse({ e: "pv", p: "/", q: { voucher: "SECRET" } }).ok).toBe(false);
    expect(parse("{not json").ok).toBe(false);
    expect(parse("[]").ok).toBe(false);
    expect(parse("null").ok).toBe(false);
  });

  test("paths: a pathname only, not /api, /preview or /_next, at most 200 characters", () => {
    expect(parse({ e: "pv", p: "/products/gamis-a" }).ok).toBe(true);
    for (const p of ["", "products", "/?voucher=x", "/#a", "/api/a", "/api", "/preview/home", "/preview", "/_next/static/x.js", "/a b", "/\u0000", `/${"a".repeat(200)}`, "//evil.example"]) {
      expect(parse({ e: "pv", p }).ok, JSON.stringify(p)).toBe(false);
    }
    expect(parse({ e: "pv", p: `/${"a".repeat(199)}` }).ok).toBe(true);
    expect(parse({ e: "pv", p: "/apiary" }).ok).toBe(true);
  });

  test("the stored path goes through the route allowlist (paths.ts): secrets and unknown routes never stored", () => {
    expect(parse({ e: "pv", p: "/claim/Zx9-secretCardToken_123" })).toMatchObject({ ok: true, event: { path: "/claim/[token]" } });
    expect(parse({ e: "pv", p: "/%63laim/rawtoken" })).toMatchObject({ ok: true, event: { path: "/(lainnya)" } });
    expect(parse({ e: "pv", p: "/orders/ORD-20261222-12345678" })).toMatchObject({ ok: true, event: { path: "/orders/[orderNo]" } });
    expect(parse({ e: "pv", p: "/products/gamis-a" })).toMatchObject({ ok: true, event: { path: "/products/gamis-a" } });
  });

  test("UTM values over 100 characters or with control characters are refused", () => {
    expect(parse({ e: "pv", p: "/", q: { utm_campaign: "x".repeat(101) } }).ok).toBe(false);
    expect(parse({ e: "pv", p: "/", q: { utm_campaign: "x".repeat(100) } }).ok).toBe(true);
    expect(parse({ e: "pv", p: "/", q: { utm_source: "ig\nx" } }).ok).toBe(false);
  });

  test("a referrer string over 2048 characters is refused", () => {
    expect(parse({ e: "pv", p: "/", r: `https://www.google.com/${"a".repeat(2048)}` }).ok).toBe(false);
  });
});
