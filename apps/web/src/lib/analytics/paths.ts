// Which path a stored event carries (docs/plans/visitor-analytics.md §3.2, security review of S2). An
// ALLOWLIST of the storefront's public route shapes, not a blocklist of secret ones: a route added
// later, an encoded variant (`/%63laim/<token>`), a doubled slash or any made-up URL is stored as
// OTHER_PATH, so no token, order number or attacker-chosen string can reach analytics_events.path, and
// the "Halaman teratas" table cannot be flooded with junk paths. Routes whose segment is itself a
// secret or personal are stored as their pattern. paths.test.ts fails when a new app/**/page.tsx
// route is missing here. Pure, client-safe (the beacon in S3 shares it).

export const OTHER_PATH = "/(lainnya)";

const STATIC_PATHS = new Set([
  "/",
  "/about",
  "/account",
  "/account/complete-profile",
  "/blog",
  "/cart",
  "/checkout",
  "/checkout/finish",
  "/claim",
  "/consent",
  "/faq",
  "/how-to-order",
  "/links",
  "/login",
  "/login/link",
  "/orders",
  "/privacy-policy",
  "/returns-exchange",
  "/shipping",
  "/terms-of-service",
]);

/** Same rule as admin's product form (apps/admin products/actions.ts SLUG_PATTERN). */
const PRODUCT_PATH = /^\/products\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
/** A blog post's slug is public and shaped like a product slug (3-80 chars, lowercase words), so the
 * page is stored as its own path: "Halaman teratas" then shows which articles are read. */
const BLOG_PATH = /^\/blog\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const SLUG_MAX = 150;

/** Dynamic routes whose segment must never be stored: the raw thank-you-card token (stored only
 * hashed anywhere else) and an order number (would tie a visitor key to one order). Matched only on
 * the exact canonical shape; any variant falls through to OTHER_PATH. */
const PATTERNED: readonly (readonly [RegExp, string])[] = [
  [/^\/claim\/[^/]+$/, "/claim/[token]"],
  [/^\/orders\/[^/]+$/, "/orders/[orderNo]"],
];

/** Every shape storedPath can return, for paths.test.ts and the rollup (S4). */
export const KNOWN_ROUTE_SHAPES = [...STATIC_PATHS, "/products/[slug]", "/blog/[slug]", ...PATTERNED.map(([, shape]) => shape)];

export function storedPath(path: string): string {
  if (STATIC_PATHS.has(path)) return path;
  const product = PRODUCT_PATH.exec(path);
  if (product && product[1]!.length <= SLUG_MAX) return path;
  const post = BLOG_PATH.exec(path);
  if (post && post[1]!.length <= 80) return path;
  for (const [pattern, shape] of PATTERNED) if (pattern.test(path)) return shape;
  return OTHER_PATH;
}
