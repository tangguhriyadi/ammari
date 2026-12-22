import { expect, test } from "./fixtures";
import { loginAs } from "./helpers/login";
import { resetExtraPagesToNeverSaved } from "./helpers/extra-pages-seed";
import { E2E_SUPER_ADMIN_EMAIL } from "./global-setup";

// Konten > Halaman Info > Tentang Ammari and FAQ open in the never-saved state (no info_pages row yet)
// instead of an error page, and the overview lists them. At 390px and 1280px.

const VIEWPORTS = [{ width: 390, height: 844 }, { width: 1280, height: 900 }];

test.describe("Tentang Ammari and FAQ editors, never saved", () => {
  test.beforeEach(async ({ page }) => {
    await resetExtraPagesToNeverSaved();
    await loginAs(page, E2E_SUPER_ADMIN_EMAIL);
  });

  test("the overview lists both as not yet live", async ({ page }) => {
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.goto("/content/pages");
      for (const slug of ["about", "faq"]) {
        await expect(page.getByTestId(`info-page-row-${slug}`)).toBeVisible();
        await expect(page.getByTestId(`info-page-row-${slug}`).getByText("Belum tayang")).toBeVisible();
      }
      await expect(page.getByText("This page couldn't load")).toHaveCount(0);
    }
  });

  test("/content/pages/about opens empty, Terbitkan waits for a first save, then the draft saves and publishes", async ({ page }) => {
    for (const viewport of VIEWPORTS) {
      await resetExtraPagesToNeverSaved();
      await page.setViewportSize(viewport);
      await page.goto("/content/pages/about");
      await expect(page.getByRole("heading", { name: "Tentang Ammari", exact: true })).toBeVisible();
      await expect(page.locator("#info-page-title")).toHaveValue("Tentang Ammari");
      await expect(page.getByText("belum tampil di toko online")).toBeVisible();
      await expect(page.getByRole("button", { name: "Terbitkan" })).toBeDisabled();
      await expect(page.getByText("This page couldn't load")).toHaveCount(0);

      await page.getByTestId("info-page-body-editor").locator('[contenteditable="true"]').fill(`Cerita Ammari ${viewport.width}`);
      await page.getByRole("button", { name: "Simpan draf" }).click();
      await expect(page.getByRole("button", { name: "Terbitkan" })).toBeEnabled();
      await page.getByRole("button", { name: "Terbitkan" }).click();
      await expect(page.getByText("belum tampil di toko online")).toHaveCount(0);
    }
  });

  test("/content/pages/faq opens empty; add, Naik/Turun/Hapus, limit, save, publish", async ({ page }) => {
    for (const viewport of VIEWPORTS) {
      await resetExtraPagesToNeverSaved();
      await page.setViewportSize(viewport);
      await page.goto("/content/pages/faq");
      await expect(page.getByRole("heading", { name: "FAQ", exact: true })).toBeVisible();
      await expect(page.getByTestId("faq-empty-note")).toBeVisible();
      await expect(page.getByTestId("faq-not-published-note")).toBeVisible();
      await expect(page.getByRole("button", { name: "Tambah pertanyaan" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Terbitkan" })).toBeDisabled();
      await expect(page.getByText("This page couldn't load")).toHaveCount(0);

      // Saving an incomplete question is refused with a message.
      await page.getByRole("button", { name: "Tambah pertanyaan" }).click();
      await page.getByRole("button", { name: "Simpan draf" }).click();
      await expect(page.getByText("Pertanyaan wajib diisi.")).toBeVisible();

      await page.locator('input[id$="-question"]').fill("Pertanyaan pertama?");
      await page.locator('textarea[id$="-answer"]').fill("Jawaban pertama.\nBaris kedua.");
      await page.getByRole("button", { name: "Tambah pertanyaan" }).click();
      await page.locator('input[id$="-question"]').nth(1).fill("Pertanyaan kedua?");
      await page.locator('textarea[id$="-answer"]').nth(1).fill("Jawaban kedua.");

      await expect(page.getByRole("button", { name: "Naikkan pertanyaan 1" })).toBeDisabled();
      await page.getByRole("button", { name: "Turunkan pertanyaan 1" }).click();
      await expect(page.locator('input[id$="-question"]').first()).toHaveValue("Pertanyaan kedua?");

      await page.getByRole("button", { name: "Hapus pertanyaan 1" }).click();
      await expect(page.getByTestId("faq-card")).toHaveCount(1);
      await expect(page.locator('input[id$="-question"]')).toHaveValue("Pertanyaan pertama?");

      await page.getByRole("button", { name: "Simpan draf" }).click();
      await expect(page.getByRole("button", { name: "Terbitkan" })).toBeEnabled();
      await page.getByRole("button", { name: "Terbitkan" }).click();
      await expect(page.getByTestId("faq-not-published-note")).toHaveCount(0);
    }
  });

  test("the add button stops at 30 questions", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[1]!);
    await page.goto("/content/pages/faq");
    const add = page.getByRole("button", { name: "Tambah pertanyaan" });
    for (let index = 0; index < 30; index += 1) await add.click();
    await expect(page.getByTestId("faq-card")).toHaveCount(30);
    await expect(add).toBeDisabled();
  });
});
