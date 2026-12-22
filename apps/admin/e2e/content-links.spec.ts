import { expect, test } from "./fixtures";
import { loginAs } from "./helpers/login";
import { resetLinkPageToNeverSaved } from "./helpers/link-page-seed";
import { E2E_SUPER_ADMIN_EMAIL } from "./global-setup";

// Konten > Halaman Link opens in the never-saved state (draft_buttons null) and shows the defaults
// instead of an error page: the shop button first, with Add / Naik / Turun / Hapus controls.
// At 390px and 1280px.

test("/content/links opens with a never-saved page and shows the default buttons (no error page)", async ({ page }) => {
  await resetLinkPageToNeverSaved();
  await loginAs(page, E2E_SUPER_ADMIN_EMAIL);

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/content/links");
    await expect(page.getByRole("heading", { name: "Halaman Link", exact: true })).toBeVisible();
    await expect(page.getByTestId("link-page-defaults-note")).toBeVisible();
    await expect(page.getByLabel("Label").first()).toHaveValue("Belanja di Website");
    await expect(page.getByLabel("Tautan").first()).toHaveValue("/");
    await expect(page.getByRole("button", { name: "Tambah tombol" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Naikkan tombol 1" })).toBeDisabled();
    await expect(page.getByText("This page couldn't load")).toHaveCount(0);
  }
});
