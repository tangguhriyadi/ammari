import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { LAST_ATTACHMENT_REFUSED, addOnDetail, describeOnDetail, expectNoHorizontalScroll, voidOnDetail } from "./helpers/attachments";
import { loginAs } from "./helpers/login";
import { E2E_LEGACY_ATTACHMENTS, E2E_LEGACY_ATTACHMENTS_NO_FINANCE_EMAIL } from "./global-setup";

// docs/plans/books-from-october.md session S9: attachments on a legacy purchase ("Pembelian lama"),
// which starts with none. At 390px (CardList) AND 1280px (TableContainer), CLAUDE.md.

const LAYOUTS = [
  { name: "390", viewport: { width: 390, height: 844 }, row: "legacy-card", hiddenRow: "legacy-row" },
  { name: "1280", viewport: { width: 1280, height: 800 }, row: "legacy-row", hiddenRow: "legacy-card" },
] as const;

async function photo(seed: number, name: string) {
  const buffer = await sharp({ create: { width: 600, height: 800, channels: 3, background: { r: 40, g: seed % 256, b: (seed >> 8) % 256 } } })
    .jpeg()
    .toBuffer();
  return { name, mimeType: "image/jpeg", buffer };
}

for (const layout of LAYOUTS) {
  test.describe(`Lampiran pembelian lama at ${layout.name}px`, () => {
    test.use({ viewport: layout.viewport });

    test("starts without one, adds two, edits, voids; the last cannot be voided", async ({ page }) => {
      test.setTimeout(180_000);
      const seed = (Date.now() % 50_000) + Number(layout.name);
      const { fabric, email } = E2E_LEGACY_ATTACHMENTS[layout.name];
      const listPath = `/purchases/legacy?q=${encodeURIComponent(fabric)}`;
      await loginAs(page, email);
      await page.goto(listPath);
      const row = page.getByTestId(layout.row);
      await expect(row).toHaveCount(1);
      await expect(row).toBeVisible();
      await expect(row.getByTestId("attachment-count")).toContainText("Tanpa lampiran");
      await expect(page.getByTestId(layout.hiddenRow)).toBeHidden();
      await expectNoHorizontalScroll(page);

      await row.getByRole("link").first().click();
      await expect(page.getByRole("heading", { level: 1, name: fabric })).toBeVisible();
      const detailUrl = page.url();
      await expect(page.getByRole("heading", { name: "Lampiran (0)" })).toBeVisible();
      await addOnDetail(page, await photo(seed, "nota-lama.jpg"), "Nota toko lama");
      await expect(page.getByRole("heading", { name: "Lampiran (1)" })).toBeVisible();
      await expect(page.getByText(LAST_ATTACHMENT_REFUSED)).toBeVisible();
      await expect(page.getByRole("button", { name: "Hapus lampiran 1" })).toHaveCount(0);
      await addOnDetail(page, await photo(seed + 1, "transfer.jpg"), "Screenshot transfer");
      await describeOnDetail(page, 2, "Screenshot transfer ke toko");
      await voidOnDetail(page, 1, "Nota milik toko lain");
      await expect(page.getByRole("heading", { name: "Lampiran (1)" })).toBeVisible();
      await expect(page.getByTestId("voided-attachments").locator("summary")).toHaveText("Riwayat lampiran (1)");
      const href = (await page.getByTestId("attachment").getByRole("link", { name: /Buka lampiran 2/ }).getAttribute("href"))!;
      const response = await page.request.get(href);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-disposition"]).toBe('inline; filename="pembelian-lama-2026-10-12-lampiran-2.jpg"');
      await expectNoHorizontalScroll(page);

      await page.goto(listPath);
      await expect(row.getByTestId("attachment-count")).toContainText("1 lampiran");
      if (layout.name === "1280") await expect(page.getByRole("columnheader", { name: "Lampiran" })).toBeVisible();

      // Without finance.view_profit: no section, no count, and the file is refused.
      await page.context().clearCookies();
      await loginAs(page, E2E_LEGACY_ATTACHMENTS_NO_FINANCE_EMAIL);
      await page.goto(detailUrl);
      await expect(page.getByRole("heading", { level: 1, name: fabric })).toBeVisible();
      await expect(page.getByRole("heading", { name: /^Lampiran/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Tambah lampiran" })).toHaveCount(0);
      await page.goto(listPath);
      await expect(row).toBeVisible();
      await expect(page.getByTestId("attachment-count")).toHaveCount(0);
      expect((await page.request.get(href)).status()).toBe(403);
    });
  });
}
