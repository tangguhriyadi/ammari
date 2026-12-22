import { expect, test, type Page } from "@playwright/test";
import { loginAs } from "./helpers/login";
import { E2E_VISITORS_EMAILS, E2E_VISITORS_FORBIDDEN_EMAIL, E2E_VISITORS_PRODUCT_NAME } from "./global-setup";

// docs/plans/visitor-analytics.md S5: "Pengunjung" (/visitors). global-setup.ts seeds the rollups for
// yesterday and the day before, so the default "7 hari" range has fixed numbers (see the comment there).
// Each layout runs at 390px AND 1280px (CLAUDE.md): the list sections render two independent layouts
// (CardList on a phone, TableContainer from md), so a test pinned to one could pass with the other
// broken. Locators below are narrowed to what is visible at the current width.

const LAYOUTS = [
  { label: "390px", key: "390", viewport: { width: 390, height: 844 } },
  { label: "1280px", key: "1280", viewport: { width: 1280, height: 800 } },
] as const;

const rupiah = (amount: string) => new RegExp(`Rp\\s?${amount.replace(/\./g, "\\.")}`);

/** The page never scrolls sideways; on failure the elements sticking out are named. */
async function expectNoHorizontalScroll(page: Page) {
  const overflowing = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      if (root.scrollWidth <= root.clientWidth) return [];
      return [...document.querySelectorAll("body *")]
        .filter((element) => element.getBoundingClientRect().right > root.clientWidth + 1)
        .slice(0, 5)
        .map((element) => `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}`);
    });
  await expect.poll(overflowing).toEqual([]);
}

for (const layout of LAYOUTS) {
  test.describe(layout.label, () => {
    test.use({ viewport: layout.viewport });

    test(`the owner reads the seeded rollups, and the empty states hold (${layout.label})`, async ({ page }) => {
      await loginAs(page, E2E_VISITORS_EMAILS[layout.key]);

      // --- Seeded: the default 7 days = yesterday + the day before.
      await page.goto("/visitors");
      await expect(page.getByRole("heading", { name: "Pengunjung", level: 1 })).toBeVisible();
      await expect(page.getByTestId("visitors-empty")).toHaveCount(0);

      await expect(page.getByTestId("kpi-visitors-value")).toHaveText("150");
      await expect(page.getByTestId("kpi-visitors")).toContainText("Pengunjung unik dihitung per hari");
      await expect(page.getByTestId("kpi-visitors")).toContainText("Belum ada data pembanding");
      await expect(page.getByTestId("kpi-sessions-value")).toHaveText("180");
      await expect(page.getByTestId("kpi-page-views-value")).toHaveText("600");
      await expect(page.getByTestId("kpi-conversion-value")).toHaveText("4,4%");

      await expect(page.getByRole("heading", { name: "Pengunjung per hari" })).toBeVisible();
      await expect(page.getByTestId("visitors-daily-summary")).toContainText("150 pengunjung unik dan 600 halaman dilihat");

      // The funnel, with the step % and the overall %.
      await expect(page.getByTestId("funnel-view_item-count")).toHaveText("80");
      await expect(page.getByTestId("funnel-add_to_cart-count")).toHaveText("40");
      await expect(page.getByTestId("funnel-begin_checkout-count")).toHaveText("20");
      await expect(page.getByTestId("funnel-purchase-count")).toHaveText("8");
      await expect(page.getByTestId("funnel-add_to_cart-rates")).toHaveText("50% dari langkah sebelumnya · 50% dari Lihat produk");
      await expect(page.getByTestId("funnel-purchase-rates")).toHaveText("40% dari langkah sebelumnya · 10% dari Lihat produk");

      // Sources: link in bio is a flag on the source, with its campaign nested.
      const sources = page.getByTestId("visitors-sources");
      const bioCard = sources.locator(layout.key === "390" ? "li:visible" : "tr:visible").filter({ hasText: "Instagram (lewat link in bio)" });
      await expect(bioCard).toBeVisible();
      await expect(bioCard).toContainText("80");
      await expect(bioCard).toContainText(rupiah("1.800.000"));
      await expect(bioCard).toContainText("7,5%");
      await bioCard.locator("summary").click();
      await expect(bioCard.getByTestId("source-campaign")).toContainText("lebaran");
      await expect(bioCard.getByTestId("source-campaign")).toContainText("80 sesi");
      await expect(sources.locator(layout.key === "390" ? "li:visible" : "tr:visible").filter({ hasText: "Langsung" })).toContainText("50");

      // Top products: dilihat, keranjang, dibayar.
      const productRow = page.getByTestId("visitors-products").locator(layout.key === "390" ? "li:visible" : "tr:visible").filter({ hasText: E2E_VISITORS_PRODUCT_NAME });
      await expect(productRow).toContainText("50");
      await expect(productRow).toContainText("25");
      await expect(productRow).toContainText("6");

      // Top pages, devices, cities.
      const pageRow = (text: string) => page.getByTestId("visitors-pages").locator(layout.key === "390" ? "li:visible" : "tr:visible").filter({ hasText: text });
      await expect(pageRow("Halaman lain")).toContainText("50");
      await expect(pageRow("/products")).toContainText("250");
      const device = page.getByTestId("visitors-device-types").locator(layout.key === "390" ? "li:visible" : "tr:visible").filter({ hasText: "Ponsel" });
      await expect(device).toContainText("150");
      await expect(device).toContainText("83,3%");
      const city = page.getByTestId("visitors-cities").locator(layout.key === "390" ? "li:visible" : "tr:visible");
      await expect(city.filter({ hasText: "Bandung, Jawa Barat" })).toContainText("100");
      await expect(city.filter({ hasText: "Tidak diketahui" })).toContainText("50");

      // The staff opt-out buttons open the storefront in a new tab with the flag param.
      const optOut = page.getByRole("link", { name: "Jangan hitung perangkat ini di statistik" });
      await expect(optOut).toHaveAttribute("href", /\/\?ammari_optout=1$/);
      await expect(optOut).toHaveAttribute("target", "_blank");
      await expect(page.getByRole("link", { name: "Hitung lagi" })).toHaveAttribute("href", /\/\?ammari_optout=0$/);
      await expectNoHorizontalScroll(page);

      // --- Ranges: 30 days keeps the same data; the tab is the URL.
      await page.getByRole("navigation", { name: "Pilih rentang tanggal" }).getByRole("link", { name: "30 hari" }).click();
      await expect(page).toHaveURL(/range=30d/);
      await expect(page.getByTestId("kpi-visitors-value")).toHaveText("150");

      // --- Empty: a custom range with no data at all, then today (no events: the live preview is empty).
      await page.goto("/visitors?range=custom&from=2020-01-01&to=2020-01-07");
      await expect(page.getByTestId("visitors-empty")).toBeVisible();
      await expect(page.getByTestId("kpi-visitors-value")).toHaveText("0");
      await expect(page.getByTestId("kpi-conversion-value")).toHaveText("-");
      await expect(page.getByTestId("funnel-view_item-count")).toHaveText("0");
      await expect(page.getByTestId("funnel-add_to_cart-rates")).toHaveText("- dari langkah sebelumnya · - dari Lihat produk");
      await expect(page.getByText("Belum ada data sumber.")).toBeVisible();
      await expect(page.getByText("Belum ada produk yang dilihat.")).toBeVisible();
      await expectNoHorizontalScroll(page);

      await page.goto("/visitors?range=today");
      await expect(page.getByRole("heading", { name: "Pengunjung", level: 1 })).toBeVisible();
      await expect(page.getByTestId("visitors-empty")).toBeVisible();
      await expect(page.getByTestId("kpi-visitors-value")).toHaveText("0");

      // An invalid custom range falls back to 7 days and says so; the seeded numbers are back.
      await page.goto("/visitors?range=custom&from=2020-02-01&to=2020-01-01");
      await expect(page.getByText("Pilih rentang yang valid")).toBeVisible();
      await expect(page.getByTestId("kpi-visitors-value")).toHaveText("150");
    });
  });
}

test("a role without analytics.view is refused and has no Pengunjung menu", async ({ page }) => {
  await loginAs(page, E2E_VISITORS_FORBIDDEN_EMAIL);
  await page.goto("/visitors");
  await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  await expect(page.getByTestId("kpi-visitors")).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Pengunjung" })).toHaveCount(0);
});

test("the owner sees Pengunjung in the menu", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await loginAs(page, E2E_VISITORS_EMAILS["1280"]);
  await page.goto("/visitors");
  await expect(page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Pengunjung" })).toBeVisible();
});
