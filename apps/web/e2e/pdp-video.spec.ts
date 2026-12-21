import { expect, test } from "@playwright/test";
import { E2E_PRODUCT_NAME, E2E_PRODUCT_SLUG } from "./storefront-fixtures";
import { addReadyProductVideo, removeProductVideo } from "./helpers/media-db";

// Product page video (docs/plans/hero-carousel-and-product-video.md §5), at 390px and 1280px: the
// video is the first gallery item and shows its poster first; a tap plays it muted, looped and
// inline with controls (never with sound); it does not start by itself under reduced motion; the
// page carries one VideoObject next to the ProductGroup. There is no committed video file, so
// playback is asserted through the player's markup and sources, not decoded frames.

const PDP = `/products/${E2E_PRODUCT_SLUG}`;
let videoId: string;

test.beforeAll(async ({ request }) => {
  videoId = await addReadyProductVideo(request, E2E_PRODUCT_SLUG);
});

test.afterAll(async ({ request }) => {
  await removeProductVideo(request, E2E_PRODUCT_SLUG, videoId);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("poster first, tap to play muted inline; the thumbnail marks it as a video", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" }); // nothing starts by itself
      await page.goto(PDP);
      const main = page.getByTestId("gallery-main");
      await expect(main).toHaveAttribute("aria-label", /^Putar video 1 dari \d+$/);
      await expect(page.getByTestId("gallery-current").locator("img")).toHaveAttribute("src", /api\/test\/fixtures\/beige\/1600\.webp$/);
      await expect(page.getByTestId("gallery-video-player")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Lihat video 1 dari/ })).toBeVisible();

      await page.getByTestId("gallery-video-play").click();
      const player = page.getByTestId("gallery-video-player");
      await expect(player).toBeVisible();
      expect(await player.evaluate((video: HTMLVideoElement) => ({ muted: video.muted, loop: video.loop, inline: video.playsInline, controls: video.controls }))).toEqual({
        muted: true,
        loop: true,
        inline: true,
        controls: true,
      });
      const sources = await player.locator("source").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("type"), node.getAttribute("src")]));
      const size = viewport.width >= 768 ? "1080" : "720";
      expect(sources[0]?.[0]).toBe("video/webm");
      expect(sources.at(-1)).toEqual(["video/mp4", expect.stringMatching(new RegExp(`api/test/fixtures/video-e2e/${size}\\.mp4$`))]);
      // Tapping a video never opens the photo viewer.
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    test("without reduced motion the first-item video starts by itself (muted) once in view", async ({ page }) => {
      await page.goto(PDP);
      await expect(page.getByTestId("gallery-video-player")).toBeVisible();
      expect(await page.getByTestId("gallery-video-player").evaluate((video: HTMLVideoElement) => video.muted)).toBe(true);
    });
  });
}

test("VideoObject JSON-LD sits next to the ProductGroup", async ({ page }) => {
  await page.goto(PDP);
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const parsed = blocks.map((text) => JSON.parse(text) as Record<string, unknown>);
  expect(parsed.some((block) => block["@type"] === "ProductGroup")).toBe(true);
  const video = parsed.find((block) => block["@type"] === "VideoObject");
  expect(video).toMatchObject({
    name: `Video ${E2E_PRODUCT_NAME} 1`,
    thumbnailUrl: [expect.stringMatching(/api\/test\/fixtures\/beige\/1600\.jpg$/)],
    contentUrl: expect.stringMatching(/api\/test\/fixtures\/video-e2e\/1080\.mp4$/),
    uploadDate: "2026-12-20T03:00:00.000Z",
    duration: "PT13S",
  });
  expect(typeof video?.description).toBe("string");
});
