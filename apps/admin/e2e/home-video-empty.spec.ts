import { expect, test } from "./fixtures";
import { loginAs } from "./helpers/login";
import { resetHomeVideoSectionToEmpty } from "./helpers/home-video-seed";
import { E2E_SUPER_ADMIN_EMAIL } from "./global-setup";

// Regression: /content/video crashed ("Attempted to call emptyHomeVideoItem() from the server ...")
// when the `video` section had never been saved (draft_content = '{}'), because the server page
// called a helper exported from a "use client" file. Runs against the production-like e2e server.

test("/content/video opens with a never-saved section and shows the empty form (no error page)", async ({ page }) => {
  await resetHomeVideoSectionToEmpty();
  await loginAs(page, E2E_SUPER_ADMIN_EMAIL);

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/content/video");
    await expect(page.getByRole("heading", { name: "Video", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Tambah video" })).toBeVisible();
    await expect(page.getByText("This page couldn't load")).toHaveCount(0);
  }

  // Same helper pattern on the hero page (emptyHeroSlide) must not crash either.
  await page.goto("/content/hero");
  await expect(page.getByLabel("Headline").first()).toBeVisible();
});
