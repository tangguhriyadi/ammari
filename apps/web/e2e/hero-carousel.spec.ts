import { expect, test, type Page } from "@playwright/test";
import { E2E_SLIDE_TITLES, publishHeroSlides, restoreHero } from "./helpers/media-db";

// Homepage hero carousel (docs/plans/hero-carousel-and-product-video.md §4), at 390px and 1280px:
// slide 1 is server-rendered as the LCP with only its own media loaded, autoplay advances and
// pauses on hover/focus/the pause button, swipe (390) and keyboard/arrows (1280) navigate, and
// prefers-reduced-motion never autoplays.

const VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "1280", width: 1280, height: 900 },
] as const;

let previousHero: string | null;

test.beforeAll(async ({ request }) => {
  previousHero = await publishHeroSlides(request);
});

test.afterAll(async ({ request }) => {
  await restoreHero(request, previousHero);
});

function activeSlide(page: Page) {
  return page.locator('[data-testid="hero-slide"][data-active="true"]');
}

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.name}px`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("slide 1 is server-rendered as the LCP; the other slides' media is not loaded up front; carousel semantics", async ({ page }) => {
      const response = await page.request.get("/");
      const html = await response.text();
      // Server HTML: the first slide's title (as the page h1) and its image, eager + high priority.
      expect(html).toContain(E2E_SLIDE_TITLES[0]);
      expect(html).toMatch(/<img[^>]*fetchPriority="high"[^>]*api\/test\/fixtures\/hero\/1600\.webp|<img[^>]*api\/test\/fixtures\/hero\/1600\.webp[^>]*fetchPriority="high"/i);

      await page.goto("/");
      const carousel = page.getByTestId("hero-carousel");
      await expect(carousel).toHaveAttribute("aria-roledescription", "carousel");
      await expect(page.getByRole("heading", { level: 1, name: E2E_SLIDE_TITLES[0] })).toBeVisible();
      await expect(page.getByRole("group", { name: "Slide 1 dari 3" })).toHaveAttribute("aria-roledescription", "slide");
      // Inactive slides are hidden from assistive tech and the tab order.
      await expect(page.locator('[data-testid="hero-slide"][data-active="false"]').first()).toHaveAttribute("aria-hidden", "true");
      await expect(page.getByTestId("hero-dot")).toHaveCount(3);
      // Slides 2 and 3 carry no <img> yet, so nothing downloads for them before they are due.
      await expect(page.getByTestId("hero-slide").nth(0).locator("img")).toHaveCount(1);
      await expect(page.getByTestId("hero-slide").nth(1).locator("img")).toHaveCount(0);
      await expect(page.getByTestId("hero-slide").nth(2).locator("img")).toHaveCount(0);
    });

    test("autoplay advances; holds while keyboard-focused or hovered; any dot click stops it for the visit", async ({ page }) => {
      await page.goto("/");
      const carousel = page.getByTestId("hero-carousel");
      await expect(carousel).toHaveAttribute("data-autoplay", "on");
      await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[1], { timeout: 8000 });

      await page.getByTestId("hero-dot").nth(1).focus();
      await expect(carousel).toHaveAttribute("data-autoplay", "off");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect(carousel).toHaveAttribute("data-autoplay", "on");

      if (viewport.width >= 1280) {
        await carousel.hover();
        await expect(carousel).toHaveAttribute("data-autoplay", "off");
        await page.mouse.move(0, viewport.height - 1);
        await expect(carousel).toHaveAttribute("data-autoplay", "on");
      }

      await page.getByRole("button", { name: "Slide 1 dari 3" }).click();
      await expect(carousel).toHaveAttribute("data-index", "0");
      await expect(carousel).toHaveAttribute("data-autoplay", "off");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      if (viewport.width >= 1280) await page.mouse.move(0, viewport.height - 1);
      await page.waitForTimeout(6000); // past the 5 s interval
      await expect(carousel).toHaveAttribute("data-index", "0");
      await expect(carousel).toHaveAttribute("data-autoplay", "off");
    });

    test("no arrow buttons and no pause button; the dots are 8px circles 10px apart with a 24px hit area", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("button", { name: /Slide (sebelumnya|berikutnya)|Jeda|Putar slide/ })).toHaveCount(0);
      await expect(page.getByTestId("hero-pause")).toHaveCount(0);
      const dots = page.getByTestId("hero-dot");
      await expect(dots).toHaveCount(3);
      const geometry = await dots.evaluateAll((nodes) =>
        nodes.map((node) => {
          const circle = node.querySelector("span")!;
          const hit = node.getBoundingClientRect();
          const rect = circle.getBoundingClientRect();
          const style = getComputedStyle(circle);
          return { w: rect.width, h: rect.height, cx: rect.x + rect.width / 2, hitW: hit.width, hitH: hit.height, radius: style.borderTopLeftRadius, bg: style.backgroundColor, border: style.borderTopColor, borderW: style.borderTopWidth };
        }),
      );
      for (const dot of geometry) {
        expect([dot.w, dot.h]).toEqual([8, 8]);
        expect(dot.hitW).toBeGreaterThanOrEqual(24);
        expect(dot.hitH).toBeGreaterThanOrEqual(24);
        expect(parseFloat(dot.radius)).toBeGreaterThanOrEqual(4);
      }
      expect(geometry[1]!.cx - geometry[0]!.cx).toBeCloseTo(18, 0); // 8px circle + 10px gap
      expect(geometry[0]!.bg).toBe("rgb(255, 255, 255)");
      expect(geometry[1]!.bg).toBe("rgba(0, 0, 0, 0)");
      // White at 70% alpha (Chromium may serialise it as oklab).
      expect(geometry[1]!.border).toMatch(/^(rgba\(255, 255, 255, 0\.7\)|oklab\(0\.99\d* [^ ]+ [^ ]+ \/ 0\.7\))$/);
      expect(geometry[1]!.borderW).toBe("1px");
      const box = (await page.getByTestId("hero-carousel").boundingBox())!;
      const middle = (geometry[0]!.cx + geometry[2]!.cx) / 2;
      expect(middle).toBeCloseTo(box.x + box.width / 2, 0);
    });

    test("a slide with no text renders no text block or heading, only its button", async ({ page, request }) => {
      await publishHeroSlides(request, { textlessLast: true });
      try {
        await page.goto("/");
        await page.getByRole("button", { name: "Slide 4 dari 4" }).click();
        const slide = activeSlide(page);
        await expect(slide.getByRole("link", { name: "LIHAT 4" })).toBeVisible();
        await expect(slide.getByTestId("hero-text-block")).toHaveCount(0);
        await expect(slide.locator("h1, h2, p")).toHaveCount(0);
        await expect(page.locator("h1")).toHaveCount(1);
      } finally {
        await publishHeroSlides(request);
      }
    });

    test("manual navigation: swipe on phones, arrow keys on desktop, dots everywhere", async ({ page }) => {
      await page.goto("/");
      const carousel = page.getByTestId("hero-carousel");

      if (viewport.width < 768) {
        const box = (await carousel.boundingBox())!;
        const y = box.y + box.height / 2;
        await carousel.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: box.x + 300, clientY: y }], changedTouches: [{ identifier: 1, clientX: box.x + 300, clientY: y }] });
        await carousel.dispatchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: box.x + 80, clientY: y + 5 }] });
        await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[1]);
      } else {
        // Keyboard: focus inside the carousel, then the arrow keys move it.
        await page.getByTestId("hero-dot").first().focus();
        await page.keyboard.press("ArrowRight");
        await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[1]);
        await page.keyboard.press("ArrowRight");
        await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[2]);
        // Slide 3's button links inside the site; its text sits on the right.
        await expect(activeSlide(page).getByRole("link", { name: "LIHAT 3" })).toHaveAttribute("href", "/about-e2e");
        await page.keyboard.press("ArrowRight");
        await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[0]);
        await page.keyboard.press("ArrowLeft");
        await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[2]);
      }

      await page.getByRole("button", { name: "Slide 1 dari 3" }).click();
      await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[0]);
      await expect(page.getByRole("button", { name: "Slide 1 dari 3" })).toHaveAttribute("aria-current", "true");
      // Light text tone on slide 2.
      await page.getByRole("button", { name: "Slide 2 dari 3" }).click();
      await expect(activeSlide(page).getByRole("heading", { level: 2, name: E2E_SLIDE_TITLES[1] })).toHaveCSS("color", "rgb(255, 255, 255)");
    });

    test("a slide's own text colour (white on a dark-tone slide) overrides the tone for its headline", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: "Slide 3 dari 3" }).click();
      await expect(activeSlide(page).getByRole("heading", { level: 2, name: E2E_SLIDE_TITLES[2] })).toHaveCSS("color", "rgb(255, 255, 255)");
      await page.getByRole("button", { name: "Slide 1 dari 3" }).click();
      await expect(activeSlide(page).getByRole("heading", { level: 1, name: E2E_SLIDE_TITLES[0] })).not.toHaveCSS("color", "rgb(255, 255, 255)");
    });

    test("entrance: the active slide's media settles to identity transform and brightness, with no layout shift from the media", async ({ page }) => {
      // Only shifts whose source is inside the hero media count here; total page CLS is asserted
      // in home.spec.ts.
      await page.addInitScript(() => {
        const win = window as unknown as { __mediaCls: number };
        win.__mediaCls = 0;
        if (!PerformanceObserver.supportedEntryTypes?.includes("layout-shift")) return;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean; sources?: { node: Node | null }[] }[]) {
            const inMedia = (entry.sources ?? []).some((source) => source.node instanceof Element && source.node.closest('[data-testid="hero-media"]'));
            if (!entry.hadRecentInput && inMedia) win.__mediaCls += entry.value;
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      await page.goto("/");
      const media = activeSlide(page).getByTestId("hero-media");
      await expect(media).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)", { timeout: 8000 });
      await expect(media).toHaveCSS("filter", /^(none|brightness\(1\))$/);
      expect(await page.evaluate(() => (window as unknown as { __mediaCls: number }).__mediaCls)).toBe(0);
    });

    test("entrance waits for the image: dark and zoomed while it loads, then runs; no-JS sees the plain image", async ({ page, browser }) => {
      await page.route("**/api/test/fixtures/hero/**", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await route.continue();
      });
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const slide = activeSlide(page);
      const media = slide.getByTestId("hero-media");
      await expect(slide).toHaveAttribute("data-entrance", "pending");
      // Held at the start state: scaled up (a non-identity matrix) while the photo is on its way.
      expect(await media.evaluate((el) => getComputedStyle(el).transform)).not.toBe("none");
      await expect(slide).toHaveAttribute("data-entrance", "run", { timeout: 5000 });
      await expect(media).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)", { timeout: 8000 });

      const plain = await browser.newContext({ javaScriptEnabled: false, viewport: { width: viewport.width, height: viewport.height } });
      const plainPage = await plain.newPage();
      await plainPage.goto(new URL("/", page.url()).toString());
      const plainSlide = plainPage.locator('[data-testid="hero-slide"][data-active="true"]');
      await expect(plainSlide).not.toHaveAttribute("data-entrance", /.+/);
      await expect(plainSlide.getByTestId("hero-media")).toHaveCSS("transform", "none");
      await plain.close();
    });

    test("prefers-reduced-motion: no autoplay and no pause control, manual navigation still works", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      const carousel = page.getByTestId("hero-carousel");
      await expect(carousel).toHaveAttribute("data-autoplay", "off");
      await expect(page.getByTestId("hero-pause")).toHaveCount(0);
      await page.waitForTimeout(6000); // past the 5 s interval
      await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[0]);
      await page.getByRole("button", { name: "Slide 2 dari 3" }).click();
      await expect(activeSlide(page)).toContainText(E2E_SLIDE_TITLES[1]);
    });
  });
}
