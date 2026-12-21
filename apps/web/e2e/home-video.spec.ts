import { expect, test, type Page } from "@playwright/test";
import { E2E_GALLERY_SLUG } from "./gallery-fixtures";
import { publishHomeVideos, restoreHomeVideos, type PublishedHomeVideos } from "./helpers/media-db";

// The homepage "Video" section (docs/plans/hero-carousel-and-product-video.md §14), at 390px and
// 1280px: stacked below md, a centred equal-height row (2-3 clips) or two columns (1 clip) from md;
// no <source> before the section nears the viewport; plays while visible, pauses when scrolled
// away; a clip linked to a product is a link to it; no layout shift inside the section; one
// VideoObject per clip; the page keeps exactly one h1. There is no committed video file (the
// fixture renditions 404), so playback is asserted through the element's own state
// (`paused`), as pdp-video.spec.ts does.

const VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "1280", width: 1280, height: 900 },
] as const;
const TITLE = "Lihat Gerakannya E2E";
const SUBTITLE = "Bahan jatuh, ringan, dan tidak menerawang.";

/** Records layout shifts from the first paint on, for the CLS check. */
async function recordLayoutShifts(page: Page) {
  await page.addInitScript(() => {
    const shifts: { value: number; inVideo: boolean }[] = [];
    (window as unknown as { __shifts: typeof shifts }).__shifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean; sources?: { node?: Node | null }[] })[]) {
        if (entry.hadRecentInput) continue;
        const inVideo = (entry.sources ?? []).some((source) => source.node instanceof Element && source.node.closest("#video") !== null);
        shifts.push({ value: entry.value, inVideo });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function boxes(page: Page) {
  return page.getByTestId("home-video-item").evaluateAll((items) =>
    items.map((item) => {
      const rect = item.getBoundingClientRect();
      return { x: rect.left, y: rect.top + window.scrollY, width: rect.width, height: rect.height };
    }),
  );
}

const paused = (page: Page, index: number) => page.getByTestId("home-video").nth(index).evaluate((video: HTMLVideoElement) => video.paused);

test.describe("three clips", () => {
  let published: PublishedHomeVideos;

  test.beforeAll(async ({ request }) => {
    published = await publishHomeVideos(request, { count: 3, title: TITLE, subtitle: SUBTITLE, linkSlug: E2E_GALLERY_SLUG });
  });

  test.afterAll(async ({ request }) => {
    await restoreHomeVideos(request, published);
  });

  for (const viewport of VIEWPORTS) {
    test.describe(`at ${viewport.name}px`, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      test("sits right after the product grid as #video with an h2; the page keeps one h1; one VideoObject per clip", async ({ page }) => {
        const html = await (await page.request.get("/")).text();
        const videoObjects = [...html.matchAll(/"@type":"VideoObject"[^<]*?"contentUrl":"([^"]+)"/g)].map((match) => match[1]);
        expect(videoObjects).toHaveLength(3);
        for (const url of videoObjects) expect(url).toMatch(/\/api\/test\/fixtures\/video-e2e\/1080\.mp4$/);
        expect(html).toContain('"name":"Video E2E 1: model berjalan memakai gamis"');
        expect(html).toContain("/api/test/fixtures/beige/1600.jpg");
        expect(html).toContain('"uploadDate":"2026-12-21T03:00:00.000Z"');

        await page.goto("/");
        const section = page.locator("section#video");
        await expect(section).toHaveAttribute("data-layout", "row");
        await expect(page.locator("h1")).toHaveCount(1);
        await expect(section.getByRole("heading", { level: 2, name: TITLE })).toBeAttached();
        await expect(section.getByText(SUBTITLE)).toBeAttached();
        const order = await page.evaluate(() => {
          const grid = document.getElementById("koleksi");
          const video = document.getElementById("video");
          return grid && video ? Boolean(grid.compareDocumentPosition(video) & Node.DOCUMENT_POSITION_FOLLOWING) && grid.nextElementSibling === video : false;
        });
        expect(order).toBe(true);
      });

      test("no <source> before the section nears the viewport; plays when visible, pauses when scrolled away, resumes; no layout shift", async ({ page }) => {
        await recordLayoutShifts(page);
        await page.goto("/");
        await expect(page.getByTestId("home-video")).toHaveCount(3);
        await expect(page.locator("#video")).toHaveAttribute("data-near", "false");
        await expect(page.locator("#video source")).toHaveCount(0);
        for (const video of await page.getByTestId("home-video").all()) {
          await expect(video).toHaveAttribute("preload", "none");
          await expect(video).not.toHaveAttribute("controls", /.*/);
          expect(await video.evaluate((element: HTMLVideoElement) => ({ muted: element.muted, loop: element.loop, inline: element.playsInline }))).toEqual({
            muted: true,
            loop: true,
            inline: true,
          });
        }
        await expect(page.locator("#video button")).toHaveCount(0);
        const before = await boxes(page);

        await page.getByTestId("home-video-item").first().scrollIntoViewIfNeeded();
        await expect(page.locator("#video")).toHaveAttribute("data-near", "true");
        await expect(page.getByTestId("home-video").first().locator("source")).toHaveCount(2);
        await expect.poll(() => paused(page, 0)).toBe(false);

        await page.evaluate(() => window.scrollTo(0, 0));
        await expect.poll(() => paused(page, 0)).toBe(true);
        await page.getByTestId("home-video-item").first().scrollIntoViewIfNeeded();
        await expect.poll(() => paused(page, 0)).toBe(false);

        // Fixed boxes: nothing in the section moved or resized when sources attached and played.
        expect(await boxes(page)).toEqual(before);
        const shifts = await page.evaluate(() => (window as unknown as { __shifts: { value: number; inVideo: boolean }[] }).__shifts);
        expect(shifts.filter((shift) => shift.inVideo).reduce((sum, shift) => sum + shift.value, 0)).toBe(0);
      });

      test("layout: stacked full width below md, a centred equal-height row from md", async ({ page }) => {
        await page.goto("/");
        const [a, b, c] = await boxes(page);
        if (viewport.width < 768) {
          for (const box of [a!, b!, c!]) {
            expect(Math.abs(box.x - 16)).toBeLessThanOrEqual(1);
            expect(Math.abs(box.width - (viewport.width - 32))).toBeLessThanOrEqual(1);
            // The clip's own aspect (9:16).
            expect(Math.abs(box.height - (box.width * 16) / 9)).toBeLessThanOrEqual(1);
          }
          expect(Math.abs(b!.y - (a!.y + a!.height) - 16)).toBeLessThanOrEqual(1);
          expect(Math.abs(c!.y - (b!.y + b!.height) - 16)).toBeLessThanOrEqual(1);
        } else {
          for (const box of [b!, c!]) {
            expect(Math.abs(box.y - a!.y)).toBeLessThanOrEqual(1);
            expect(Math.abs(box.height - a!.height)).toBeLessThanOrEqual(1);
          }
          expect(a!.height).toBeGreaterThanOrEqual(560);
          expect(a!.height).toBeLessThanOrEqual(640);
          expect(Math.abs(b!.x - (a!.x + a!.width) - 24)).toBeLessThanOrEqual(1);
          expect(Math.abs(c!.x - (b!.x + b!.width) - 24)).toBeLessThanOrEqual(1);
          const sectionBox = (await page.locator("#video").boundingBox())!;
          const rowCenter = (a!.x + c!.x + c!.width) / 2;
          expect(Math.abs(rowCenter - (sectionBox.x + sectionBox.width / 2))).toBeLessThanOrEqual(2);
        }
      });

      test("a clip linked to a product is a link to it labelled with the product; the others are not links", async ({ page }) => {
        await page.goto("/");
        const section = page.locator("#video");
        const link = section.getByRole("link", { name: `Lihat ${published.linkedProductName}` });
        await expect(link).toHaveAttribute("href", `/products/${E2E_GALLERY_SLUG}`);
        await expect(section.getByRole("link")).toHaveCount(1);
        await link.scrollIntoViewIfNeeded();
        await link.click();
        await expect(page).toHaveURL(new RegExp(`/products/${E2E_GALLERY_SLUG}$`));
      });

      test("prefers-reduced-motion: posters only, no <video>", async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/");
        await page.locator("#video").scrollIntoViewIfNeeded();
        await expect(page.getByTestId("home-video-poster")).toHaveCount(3);
        await expect(page.getByTestId("home-video")).toHaveCount(0);
      });
    });
  }
});

test.describe("one clip", () => {
  let published: PublishedHomeVideos;

  test.beforeAll(async ({ request }) => {
    published = await publishHomeVideos(request, { count: 1, title: TITLE, subtitle: SUBTITLE, linkSlug: E2E_GALLERY_SLUG });
  });

  test.afterAll(async ({ request }) => {
    await restoreHomeVideos(request, published);
  });

  for (const viewport of VIEWPORTS) {
    test.describe(`at ${viewport.name}px`, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      test(viewport.width < 768 ? "title above a full-width clip" : "two columns: the clip (at most 640px tall) beside the title and 'Lihat produk'", async ({ page }) => {
        await page.goto("/");
        const section = page.locator("#video");
        await expect(section).toHaveAttribute("data-layout", "single");
        await section.scrollIntoViewIfNeeded();
        const [clip] = await boxes(page);
        const heading = (await section.getByRole("heading", { level: 2, name: TITLE }).boundingBox())!;
        const button = section.getByTestId("home-video-product-button");
        if (viewport.width < 768) {
          expect(Math.abs(clip!.width - (viewport.width - 32))).toBeLessThanOrEqual(1);
          expect(heading.y + heading.height).toBeLessThanOrEqual(clip!.y - (await page.evaluate(() => window.scrollY)));
          await expect(button).toBeHidden();
        } else {
          expect(Math.abs(clip!.height - 640)).toBeLessThanOrEqual(1);
          expect(Math.abs(clip!.width - 360)).toBeLessThanOrEqual(1);
          expect(heading.x).toBeGreaterThan(clip!.x + clip!.width);
          await expect(button).toBeVisible();
          await expect(button).toHaveText("Lihat produk");
          await expect(button).toHaveAttribute("href", `/products/${E2E_GALLERY_SLUG}`);
        }
        await expect(section.getByRole("link", { name: `Lihat ${published.linkedProductName}` })).toBeVisible();
      });
    });
  }
});
