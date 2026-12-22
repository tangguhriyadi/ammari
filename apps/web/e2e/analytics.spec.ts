import { expect, test, type Page } from "@playwright/test";
import { analyticsEvents, clearAnalyticsEvents } from "./helpers/analytics-db";
import { setPublishedLinkButtons } from "./helpers/link-page-db";
import { CART_E2E } from "./helpers/cart-flag";
import { E2E_PRODUCT_SLUG } from "./storefront-fixtures";

// Visitor analytics, web side (docs/plans/visitor-analytics.md §3.1, §9). The e2e server runs with
// ANALYTICS_ENABLED=true (playwright.config.ts). The beacon sends after paint, so each check polls.

const VIEWPORTS = [
  { name: "390px", width: 390, height: 844 },
  { name: "1280px", width: 1280, height: 900 },
];

// Playwright's browsers report navigator.webdriver = true, which the beacon (rightly) treats as a bot.
// Tests that expect events hide that flag; the "automated browser" test below does not.
const LOOK_HUMAN = () => Object.defineProperty(navigator, "webdriver", { get: () => false });

test.beforeEach(async ({ page }) => {
  await clearAnalyticsEvents();
  await page.addInitScript(LOOK_HUMAN);
});

test("an automated browser (navigator.webdriver) writes nothing", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/");
  await settle(page);
  expect(await analyticsEvents()).toEqual([]);
  await page.context().close();
});

async function eventsMatching(path: string) {
  return (await analyticsEvents()).filter((event) => event.path === path);
}

async function settle(page: Page) {
  // Past the idle callback's 2 s timeout, so "nothing was written" is a real assertion.
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2500);
}

for (const viewport of VIEWPORTS) {
  test(`page view and view_item are written, utm kept, voucher and other query dropped (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(`/products/${E2E_PRODUCT_SLUG}?utm_source=ig&utm_campaign=Ramadan&voucher=SECRETCODE`);
    await expect.poll(async () => (await eventsMatching(`/products/${E2E_PRODUCT_SLUG}`)).map((event) => event.event_type).sort()).toEqual(["page_view", "view_item"]);
    // Sent in order, but two beacons are handled concurrently, so the insert order is not guaranteed.
    const stored = await eventsMatching(`/products/${E2E_PRODUCT_SLUG}`);
    const pageView = stored.find((event) => event.event_type === "page_view");
    const viewItem = stored.find((event) => event.event_type === "view_item");
    expect(pageView).toMatchObject({ utm_source: "ig", utm_campaign: "ramadan", product_id: null });
    expect(viewItem?.product_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(await analyticsEvents())).not.toContain("SECRETCODE");
  });
}

test("no request goes to a third-party host", async ({ page }) => {
  const hosts = new Set<string>();
  page.on("request", (request) => hosts.add(new URL(request.url()).hostname));
  await page.goto("/");
  await settle(page);
  // Own host only (images come from the same dev server in e2e).
  expect([...hosts]).toEqual(["localhost"]);
});

test("when the server answers x-analytics: off, the page stops sending for the rest of the session", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/a", (route) => {
    requests += 1;
    return route.fulfill({ status: 204, headers: { "x-analytics": "off" } });
  });
  await page.goto("/");
  await expect.poll(() => requests).toBe(1);
  // A client-side navigation keeps the page session: no second request.
  await page.locator('footer a[href="/shipping"]').first().click();
  await page.waitForURL("**/shipping");
  await settle(page);
  expect(requests).toBe(1);
  expect(await analyticsEvents()).toEqual([]);
});

test("Global Privacy Control writes nothing", async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: { "Sec-GPC": "1" } });
  await context.addInitScript(LOOK_HUMAN);
  await context.addInitScript(() => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }));
  const page = await context.newPage();
  await page.goto("/");
  await settle(page);
  expect(await analyticsEvents()).toEqual([]);
  await context.close();
});

test("the staff opt-out flag: ?ammari_optout=1 stops counting and leaves the address bar clean; =0 counts again", async ({ page }) => {
  await page.goto("/?ammari_optout=1");
  await expect.poll(() => page.url()).toMatch(/\/$/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("ammari_analytics_optout"))).toBe("1");
  await page.goto("/faq");
  await settle(page);
  expect(await analyticsEvents()).toEqual([]);

  await page.goto("/?ammari_optout=0");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("ammari_analytics_optout"))).toBeNull();
  await expect.poll(async () => (await eventsMatching("/")).length).toBe(1);
});

test.describe("/links", () => {
  test.beforeAll(async () => {
    await setPublishedLinkButtons([{ id: "b1", label: "Belanja", url: `/products/${E2E_PRODUCT_SLUG}`, isVisible: true }]);
  });
  test.afterAll(async () => {
    await setPublishedLinkButtons(null);
  });

  test("a click keeps utm_medium=linkinbio and sends no referrer (the session's source stays)", async ({ page }) => {
    await page.goto("/links?utm_source=ig");
    await expect.poll(async () => (await eventsMatching("/links")).length).toBe(1);
    await page.getByRole("link", { name: "Belanja" }).click();
    await expect.poll(async () => (await eventsMatching(`/products/${E2E_PRODUCT_SLUG}`)).length).toBe(2);
    const [pageView] = await eventsMatching(`/products/${E2E_PRODUCT_SLUG}`);
    expect(pageView).toMatchObject({ event_type: "page_view", utm_medium: "linkinbio", referrer_host: null });
  });
});

test.describe("cart funnel", () => {
  test.skip(!CART_E2E, "needs the cart flag (pnpm test:e2e:cart)");

  test("add_to_cart and begin_checkout are written", async ({ page }) => {
    await page.goto(`/products/${E2E_PRODUCT_SLUG}`);
    await page.getByRole("button", { name: "S", exact: true }).click();
    await page.getByRole("button", { name: "Tambah ke keranjang" }).click();
    await expect.poll(async () => (await analyticsEvents()).some((event) => event.event_type === "add_to_cart")).toBe(true);
    await page.goto("/checkout");
    await expect.poll(async () => (await eventsMatching("/checkout")).map((event) => event.event_type).sort()).toEqual(["begin_checkout", "page_view"]);
  });
});
