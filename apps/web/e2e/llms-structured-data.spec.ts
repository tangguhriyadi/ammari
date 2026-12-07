import { expect, test, type Page } from "@playwright/test";
import { E2E_PRODUCT_NAME, E2E_PRODUCT_SLUG, E2E_SOLD_OUT_PRODUCT_NAME, E2E_SUPPORT_EMAIL, E2E_WHATSAPP_FORMATTED } from "./storefront-fixtures";

// /llms.txt, the homepage and a product page: status, content type, and every JSON-LD block
// parses. Not a list page (no CardList/TableContainer pair), so one viewport is enough.

async function jsonLdBlocks(page: Page): Promise<Record<string, unknown>[]> {
  const scripts = await page.locator('script[type="application/ld+json"]').allTextContents();
  expect(scripts.length).toBeGreaterThan(0);
  return scripts.map((text) => JSON.parse(text) as Record<string, unknown>);
}

test("/llms.txt is plain UTF-8 text in llmstxt.org shape, from live data, with no origin city or gateway name", async ({ request }) => {
  const response = await request.get("/llms.txt");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  const text = await response.text();
  expect(text.startsWith("# Ammari\n\n> ")).toBe(true);
  for (const heading of ["## Produk", "## Keunggulan", "## Cara belanja", "## Kontak", "## Kebijakan"]) expect(text).toContain(`\n${heading}\n`);
  expect(text).toContain(`[${E2E_PRODUCT_NAME}](`);
  expect(text).toContain(`/products/${E2E_PRODUCT_SLUG})`);
  expect(text).toMatch(new RegExp(`\\[${E2E_SOLD_OUT_PRODUCT_NAME}\\]\\([^)]+\\): .*Stok: habis \\(sold out\\)\\.`));
  expect(text).toContain(E2E_WHATSAPP_FORMATTED);
  expect(text).toContain(E2E_SUPPORT_EMAIL);
  expect(text).not.toMatch(/bandung|midtrans|dikirim\s+dari/i);
});

test("the homepage serves HTML whose JSON-LD parses, with the Organization and WebSite", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  expect(response?.headers()["content-type"]).toContain("text/html");
  const types = (await jsonLdBlocks(page)).map((block) => block["@type"]);
  expect(types).toEqual(expect.arrayContaining(["Organization", "WebSite"]));
  // Every image carries an alt attribute (empty for decorative ones).
  expect(await page.locator("img:not([alt])").count()).toBe(0);
});

test("a product page's JSON-LD parses: a ProductGroup with IDR variant offers, plus the BreadcrumbList", async ({ page }) => {
  const response = await page.goto(`/products/${E2E_PRODUCT_SLUG}`);
  expect(response?.status()).toBe(200);
  expect(response?.headers()["content-type"]).toContain("text/html");
  const blocks = await jsonLdBlocks(page);
  expect(blocks.map((block) => block["@type"])).toEqual(expect.arrayContaining(["ProductGroup", "BreadcrumbList"]));

  const group = blocks.find((block) => block["@type"] === "ProductGroup")!;
  expect(group.name).toBe(E2E_PRODUCT_NAME);
  expect(group.brand).toEqual({ "@type": "Brand", name: "Ammari" });
  const variants = group.hasVariant as Record<string, unknown>[];
  expect(variants.length).toBeGreaterThan(0);
  for (const variant of variants) {
    expect(variant["@type"]).toBe("Product");
    expect(typeof variant.sku).toBe("string");
    expect(typeof variant.color).toBe("string");
    const offers = variant.offers as Record<string, unknown>;
    expect(offers).toMatchObject({ "@type": "Offer", priceCurrency: "IDR", itemCondition: "https://schema.org/NewCondition" });
    expect(["https://schema.org/InStock", "https://schema.org/OutOfStock"]).toContain(offers.availability);
    expect(offers.hasMerchantReturnPolicy).toMatchObject({ "@type": "MerchantReturnPolicy", applicableCountry: "ID", merchantReturnDays: 1 });
    expect(offers.shippingDetails).toMatchObject({ shippingDestination: { addressCountry: "ID" } });
  }
  expect(await page.locator("img:not([alt])").count()).toBe(0);
});
