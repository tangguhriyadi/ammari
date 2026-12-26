import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { KNOWN_ROUTE_SHAPES, OTHER_PATH, storedPath } from "./paths";

// docs/plans/visitor-analytics.md §3.2 (S2 security review): only known public route shapes are
// stored; secrets in a path never are, however the path is spelled.

const APP_DIR = path.resolve(fileURLToPath(import.meta.url), "../../../app");

/** Every app/**\/page.tsx route, as Next writes it ("/products/[slug]"). */
function pageRoutes(dir = APP_DIR, prefix = ""): string[] {
  const routes: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      // Route groups "(x)" add no segment.
      const segment = /^\(.*\)$/.test(entry.name) ? "" : `/${entry.name}`;
      routes.push(...pageRoutes(path.join(dir, entry.name), `${prefix}${segment}`));
    } else if (entry.name === "page.tsx") {
      routes.push(prefix === "" ? "/" : prefix);
    }
  }
  return routes;
}

describe("storedPath", () => {
  test("public routes are stored as they are", () => {
    for (const route of ["/", "/about", "/checkout", "/checkout/finish", "/links", "/products/gamis-basic-hitam", "/products/a1", "/blog", "/blog/tips-memilih-gamis"]) {
      expect(storedPath(route), route).toBe(route);
    }
  });

  test("secret and personal segments are stored as their route pattern", () => {
    expect(storedPath("/claim/Zx9-secretCardToken_123")).toBe("/claim/[token]");
    expect(storedPath("/orders/ORD-20261222-12345678")).toBe("/orders/[orderNo]");
  });

  test("encoded, doubled, nested, cased or unknown variants are 'other', never the raw value", () => {
    for (const variant of [
      "/%63laim/rawtoken",
      "/claim//rawtoken",
      "/claim/rawtoken/extra",
      "/Claim/rawtoken",
      "/orders//ORD-1",
      "/%6Frders/ORD-1",
      "/orders/ORD-1/x",
      "/products/Gamis",
      "/blog/Tips",
      "/blog/a--b",
      "/blog/tips/extra",
      `/blog/${"a".repeat(81)}`,
      "/products/gamis--a",
      "/products/gamis/extra",
      `/products/${"a".repeat(151)}`,
      "/about/",
      "/new-route-not-listed",
      "/wp-admin",
    ]) {
      expect(storedPath(variant), variant).toBe(OTHER_PATH);
    }
  });

  test("every page route of apps/web is a known shape (add new routes to paths.ts)", () => {
    const routes = pageRoutes().filter((route) => !route.startsWith("/preview"));
    expect(routes.length).toBeGreaterThan(10);
    expect(routes.filter((route) => !KNOWN_ROUTE_SHAPES.includes(route))).toEqual([]);
  });
});
