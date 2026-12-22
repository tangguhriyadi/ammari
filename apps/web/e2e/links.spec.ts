import { expect, test } from "@playwright/test";
import { setPublishedLinkButtons } from "./helpers/link-page-db";

// /links (link in bio): published buttons in order, hidden ones absent, utm only on own-domain links,
// external links in a new tab, noindex. At 390px and 1280px.

const BUTTONS = [
  { id: "b1", label: "Belanja di Website", url: "/", isVisible: true },
  { id: "b2", label: "Tersembunyi", url: "https://hidden.example.com/x", isVisible: false },
  { id: "b3", label: "Shopee", url: "https://shopee.co.id/ammari?ref=bio", isVisible: true },
  { id: "b4", label: "Koleksi", url: "/products?x=1", isVisible: true },
  { id: "b5", label: "Berbahaya", url: "javascript:alert(1)", isVisible: true },
  { id: "b6", label: "Instagram", url: "https://www.instagram.com/ammari", isVisible: true },
];

test.beforeAll(async () => {
  await setPublishedLinkButtons(BUTTONS);
});

test.afterAll(async () => {
  await setPublishedLinkButtons(null);
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`links page at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const response = await page.goto("/links");
    expect(response?.status()).toBe(200);

    await expect(page).toHaveTitle("Link | Ammari");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /(?<!no)follow/);

    // Site chrome stays; the page itself has no heading.
    await expect(page.locator("header[data-site-header]")).toBeVisible();
    await expect(page.locator("footer")).toBeVisible();
    await expect(page.locator("main").getByRole("heading")).toHaveCount(0);
    const monogram = await page.getByTestId("links-monogram").boundingBox();
    expect(Math.round(monogram!.width)).toBe(96);
    expect(Math.round(monogram!.height)).toBe(96);

    // Order; hidden and invalid ones absent.
    const links = page.locator("main a");
    await expect(links).toHaveText(["Belanja di Website", "Shopee", "Koleksi", "Instagram"]);
    await expect(page.getByText("Tersembunyi")).toHaveCount(0);
    await expect(page.getByText("Berbahaya")).toHaveCount(0);

    // utm only on own links; the rest untouched.
    await expect(links.nth(0)).toHaveAttribute("href", "/?utm_source=linkinbio&utm_medium=social");
    await expect(links.nth(2)).toHaveAttribute("href", "/products?x=1&utm_source=linkinbio&utm_medium=social");
    await expect(links.nth(1)).toHaveAttribute("href", "https://shopee.co.id/ammari?ref=bio");
    await expect(links.nth(3)).toHaveAttribute("href", "https://www.instagram.com/ammari");

    // External: new tab + noopener. Internal: same tab.
    for (const index of [1, 3]) {
      await expect(links.nth(index)).toHaveAttribute("target", "_blank");
      await expect(links.nth(index)).toHaveAttribute("rel", /noopener/);
    }
    for (const index of [0, 2]) await expect(links.nth(index)).not.toHaveAttribute("target", "_blank");

    // Button look: full width of the column, 44px tall, 6px corners.
    const box = await links.nth(0).boundingBox();
    expect(Math.round(box!.height)).toBe(44);
    expect(box!.width).toBeLessThanOrEqual(400);
    await expect(links.nth(0)).toHaveCSS("border-radius", "6px");
  });
}

test("never published: shows the default shop button", async ({ page }) => {
  await setPublishedLinkButtons(null);
  await page.goto("/links");
  await expect(page.locator("main a").first()).toHaveText("Belanja di Website");
  await setPublishedLinkButtons(BUTTONS);
});
