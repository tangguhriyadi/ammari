import { expect, test } from "@playwright/test";
import { E2E_PRODUCT_NAME, E2E_PRODUCT_SLUG } from "./storefront-fixtures";
import { addReadyProductVideo, removeProductVideo, setVideoPosition } from "./helpers/media-db";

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
      expect(await player.evaluate((video: HTMLVideoElement) => ({ muted: video.muted, loop: video.loop, inline: video.playsInline, preload: video.preload }))).toEqual({
        muted: true,
        loop: true,
        inline: true,
        preload: "none",
      });
      const sources = await player.locator("source").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("type"), node.getAttribute("src")]));
      const size = viewport.width >= 768 ? "1080" : "720";
      expect(sources[0]?.[0]).toBe("video/webm");
      expect(sources.at(-1)).toEqual(["video/mp4", expect.stringMatching(new RegExp(`api/test/fixtures/video-e2e/${size}\\.mp4$`))]);
      // Tapping a video never opens the photo viewer.
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    test("without reduced motion the first-item video starts by itself (muted); no corner toggle; a tap pauses and shows the big play button, a second tap plays", async ({ page }) => {
      await page.goto(PDP);
      const player = page.getByTestId("gallery-video-player");
      await expect(player).toBeAttached();
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false);
      expect(await player.evaluate((video: HTMLVideoElement) => video.muted)).toBe(true);
      await expect(page.getByTestId("gallery-video-play")).toHaveCount(0);
      await expect(page.getByTestId("gallery-video-toggle")).toHaveCount(0);
      await expect(player).toHaveAttribute("role", "button");
      await expect(player).toHaveAttribute("aria-label", "Jeda video");

      // A tap anywhere on the video (the gallery's tap surface under it) pauses.
      const box = (await page.getByTestId("gallery-main").boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3);
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true);
      await expect(page.getByTestId("gallery-video-play")).toBeVisible();
      await expect(player).toHaveAttribute("aria-label", "Putar video");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3);
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false);
      await expect(page.getByTestId("gallery-video-play")).toHaveCount(0);
      await expect(player).toHaveAttribute("aria-label", "Jeda video");
    });

    test("keyboard: Enter and Space on the video toggle it; the focus ring shows", async ({ page }) => {
      await page.goto(PDP);
      const player = page.getByTestId("gallery-video-player");
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false);
      await player.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true);
      await expect(page.getByTestId("gallery-video-play")).toBeVisible();
      await page.keyboard.press("Space");
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false);
      await expect(player).toHaveCSS("outline-style", "solid");
    });
  });
}

test.describe("video as a later slide, at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no sources before the slide is active; swiping to it plays it muted", async ({ page }) => {
    // The video is the first item by default (Posisi 0): move it behind the first photo.
    await setVideoPosition(page.request, E2E_PRODUCT_SLUG, videoId, 1);
    try {
      await page.goto(PDP);
      await expect(page.getByTestId("gallery-current")).toBeVisible();
      await expect(page.locator("video")).toHaveCount(0);
      await expect(page.locator("source")).toHaveCount(0);

      await page.getByRole("button", { name: /^Lihat video 2 dari/ }).click();
      const player = page.getByTestId("gallery-video-player");
      await expect(player).toBeAttached();
      await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false);
      expect(await player.evaluate((video: HTMLVideoElement) => video.muted)).toBe(true);
    } finally {
      await setVideoPosition(page.request, E2E_PRODUCT_SLUG, videoId, 0);
    }
  });
});

test("reduced motion: the big play button shows and nothing plays until tapped", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(PDP);
  await expect(page.getByTestId("gallery-video-play")).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  await page.getByTestId("gallery-video-play").click();
  const player = page.getByTestId("gallery-video-player");
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false);
});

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
