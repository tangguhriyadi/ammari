import { expect, test } from "@playwright/test";
import { E2E_GALLERY_SLUG } from "./gallery-fixtures";
import { E2E_FEATURE_BLOCK_TITLE, E2E_HOMEPAGE_TITLE, E2E_WHY_AMMARI_HEADING } from "./storefront-fixtures";
import { publishHeroSlides, restoreHero } from "./helpers/media-db";
import { addFeatureBlockMobileImage, E2E_FEATURE_MOBILE, removeFeatureBlockMobileImage } from "./helpers/feature-block-db";

// Pixel dimensions of the seeded fixtures (storefront-fixtures.ts). Variants are named by their LONG
// edge, so a variant's srcset `w` descriptor is its real pixel width, not its file name — e.g. the
// 750x1000 mobile crop's 1600.webp is 750w. Fixtures are legacy images: the three base sizes only.
const BASE_SIZES = [400, 800, 1600];
const HERO_MOBILE_FIXTURE = { width: 750, height: 1000 };
const HERO_DESKTOP_FIXTURE = { width: 1600, height: 2400 };
const FEATURE_FIXTURE = { width: 1600, height: 1600 };

/** The descriptors a srcset must carry: one per existing variant, real width, ascending, no dupes. */
function expectedWidths({ width, height }: { width: number; height: number }): number[] {
  const widths = BASE_SIZES.map((size) => Math.round(width * Math.min(1, size / Math.max(width, height))));
  return [...new Set(widths)].sort((a, b) => a - b);
}

/** Parses "<url> <n>w, ..." into its widths, in document order (so order is asserted too). */
function realWidthDescriptors(srcset: string | null): number[] {
  return (srcset ?? "").split(",").map((entry) => Number(/(\d+)w\s*$/.exec(entry.trim())?.[1]));
}

// docs/plans/storefront-cms.md session 7's own testing plan: "homepage renders the published
// sections in order ... hidden sections don't render" — at both 390px (CLAUDE.md's mobile list-
// page rule) and the Playwright project default desktop viewport.
test.describe("/ renders the published homepage", () => {
  test("renders every published section, in order, at 390px and 1280px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    // Hero
    await expect(page.getByRole("heading", { level: 1, name: /Graceful in every/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "LIHAT KOLEKSI" })).toBeVisible();

    // Product grid
    await expect(page.getByRole("heading", { level: 2, name: E2E_HOMEPAGE_TITLE })).toBeVisible();
    await expect(page.getByText("4 produk")).toBeVisible();

    // Kenapa Ammari
    await expect(page.getByRole("heading", { level: 2, name: E2E_WHY_AMMARI_HEADING })).toBeVisible();
    await expect(page.getByText("Tidak menerawang")).toBeVisible();

    // Feature block
    await expect(page.getByRole("heading", { level: 3, name: E2E_FEATURE_BLOCK_TITLE })).toBeVisible();
    await expect(page.getByRole("link", { name: "LIHAT" }).last()).toBeVisible();

    // Section order: hero, then grid, then "kenapa ammari", then feature block.
    const headingOrder = await page.locator("h1, h2, h3").allTextContents();
    const heroIndex = headingOrder.findIndex((t) => t.includes("Graceful in every"));
    const gridIndex = headingOrder.findIndex((t) => t === E2E_HOMEPAGE_TITLE);
    const whyIndex = headingOrder.findIndex((t) => t === E2E_WHY_AMMARI_HEADING);
    const featureIndex = headingOrder.findIndex((t) => t === E2E_FEATURE_BLOCK_TITLE);
    expect(heroIndex).toBeLessThan(gridIndex);
    expect(gridIndex).toBeLessThan(whyIndex);
    expect(whyIndex).toBeLessThan(featureIndex);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: /Graceful in every/ })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: E2E_HOMEPAGE_TITLE })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: E2E_WHY_AMMARI_HEADING })).toBeVisible();
    await expect(page.getByRole("heading", { level: 3, name: E2E_FEATURE_BLOCK_TITLE })).toBeVisible();
  });

  test("hero is the eager high-priority LCP image and the feature block is lazy, both with srcset + sizes, at 390px and 1280px", async ({ page }) => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.goto("/");

      const heroImg = page.locator("section picture img").first();
      await expect(heroImg).toHaveAttribute("fetchpriority", "high");
      await expect(heroImg).toHaveAttribute("loading", "eager");
      await expect(heroImg).toHaveAttribute("sizes", /max\(100vw, /);
      // The <img> carries the mobile crop; the desktop crop is the <source>.
      expect(realWidthDescriptors(await heroImg.getAttribute("srcset"))).toEqual(expectedWidths(HERO_MOBILE_FIXTURE));
      const heroSource = page.locator("section picture source").first();
      expect(realWidthDescriptors(await heroSource.getAttribute("srcset"))).toEqual(expectedWidths(HERO_DESKTOP_FIXTURE));

      const section = page.locator("section").filter({ has: page.getByRole("heading", { level: 3, name: E2E_FEATURE_BLOCK_TITLE }) });
      const featureImg = section.locator("img").first();
      await expect(featureImg).toHaveAttribute("loading", "lazy");
      await expect(featureImg).toHaveAttribute("sizes", "max(100vw, 600px)");
      expect(realWidthDescriptors(await featureImg.getAttribute("srcset"))).toEqual(expectedWidths(FEATURE_FIXTURE));
    }
  });

  test("Hero CTA is outlined by default and fills to the solid brand colour on hover, at 390px and 1280px", async ({ page }) => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const cta = page.getByRole("link", { name: "LIHAT KOLEKSI" });

      await expect(cta).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(cta).toHaveCSS("border-color", "rgb(105, 90, 90)");
      await expect(cta).toHaveCSS("color", "rgb(105, 90, 90)");

      await cta.hover();
      await expect(cta).toHaveCSS("background-color", "rgb(105, 90, 90)");
      await expect(cta).toHaveCSS("color", "rgb(255, 255, 255)");
    }
  });

  test("a product grid tile links to its product, with ?color= only when the tile pins a colour", async ({ page }) => {
    await page.goto("/");
    const unpinnedTile = page.getByRole("link", { name: /Gamis Flowy Straight E2E/ }).first();
    await expect(unpinnedTile).toHaveAttribute("href", /\/products\/gamis-flowy-straight-e2e$/);

    const pinnedTile = page.getByRole("link", { name: /Navy E2E/ });
    await expect(pinnedTile).toHaveAttribute("href", /\/products\/gamis-flowy-straight-e2e\?color=/);
  });

  test("the feature block image links to the same product as its button, with one link in the tab order, at 390px and 1280px", async ({ page }) => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const section = page.locator("section").filter({ has: page.getByRole("heading", { level: 3, name: E2E_FEATURE_BLOCK_TITLE }) });
      const button = section.getByRole("link", { name: "LIHAT" });
      const imageLink = section.getByTestId("feature-block-image-link");

      // Exactly one accessible link in the block; the image overlay is hidden from the a11y tree
      // and skipped by Tab.
      await expect(section.getByRole("link")).toHaveCount(1);
      await expect(imageLink).toHaveAttribute("tabindex", "-1");
      await expect(imageLink).toHaveCSS("cursor", "pointer");

      const href = await button.getAttribute("href");
      expect(href).toMatch(/\/products\/outer-dress-tali-depan-e2e/);
      await expect(imageLink).toHaveAttribute("href", href!);

      await imageLink.click();
      await expect(page).toHaveURL(new RegExp(`${href!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
    }
  });
});

// Part D (docs/plans/hero-carousel-and-product-video.md): the feature block's optional phone image.
// Without one (the seeded default, tests above) there is a single <img>; with one, phones get it
// through a <picture> and wide screens keep the desktop image, in the same fixed 600px box.
test.describe("feature block phone image (art direction)", () => {
  test.beforeAll(async ({ request }) => {
    await addFeatureBlockMobileImage(request);
  });
  test.afterAll(async ({ request }) => {
    await removeFeatureBlockMobileImage(request);
  });

  for (const viewport of [
    { width: 390, height: 844, expected: "/hero-mobile/", widths: expectedWidths(E2E_FEATURE_MOBILE) },
    { width: 1280, height: 900, expected: "/feature/", widths: expectedWidths(FEATURE_FIXTURE) },
  ]) {
    test(`at ${viewport.width}px the ${viewport.width < 768 ? "phone" : "desktop"} image loads, lazily, without a layout shift`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");
      const section = page.locator("section").filter({ has: page.getByRole("heading", { level: 3, name: E2E_FEATURE_BLOCK_TITLE }) });
      const source = section.locator("picture source");
      await expect(source).toHaveAttribute("media", "(min-width: 768px)");
      expect(realWidthDescriptors(await source.getAttribute("srcset"))).toEqual(expectedWidths(FEATURE_FIXTURE));
      await expect(source).toHaveAttribute("sizes", "max(100vw, 600px)");

      const img = section.locator("picture img");
      await expect(img).toHaveAttribute("loading", "lazy");
      expect(realWidthDescriptors(await img.getAttribute("srcset"))).toEqual(expectedWidths(E2E_FEATURE_MOBILE));
      await expect(img).toHaveAttribute("sizes", "max(100vw, 450px)");

      const box = section.getByTestId("feature-block-image-link");
      const before = await box.boundingBox();
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
      expect(await img.evaluate((element: HTMLImageElement) => element.currentSrc)).toContain(viewport.expected);
      const after = await box.boundingBox();
      expect(after?.height).toBe(600);
      expect(after?.height).toBe(before?.height);
      expect(after?.width).toBe(before?.width);
    });
  }
});

// Transparent-over-hero header: homepage only; solid white everywhere else and once scrolled.
test.describe("header over the hero", () => {
  for (const viewport of [
    { name: "390", width: 390, height: 844 },
    { name: "1280", width: 1280, height: 900 },
  ]) {
    test(`transparent with white content at the top, solid white after scrolling, at ${viewport.name}px`, async ({ page }) => {
      await page.addInitScript(() => {
        const win = window as unknown as { __shifts: { value: number; nodes: string }[] };
        win.__shifts = [];
        if (!PerformanceObserver.supportedEntryTypes?.includes("layout-shift")) return;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean; sources?: { node: Node | null }[] }[]) {
            if (entry.hadRecentInput) continue;
            const nodes = (entry.sources ?? []).map((source) => (source.node instanceof Element ? `${source.node.nodeName}.${source.node.closest("header") ? "header" : source.node.closest("[data-hero-under-header]") ? "hero" : "page"}` : "?")).join(",");
            win.__shifts.push({ value: entry.value, nodes });
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");
      const header = page.locator("header[data-site-header]");
      const account = page.getByRole("link", { name: "Akun saya" });
      await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(account).toHaveCSS("color", "rgb(255, 255, 255)");
      // The hero starts at the header's own top: no gap above the media.
      const headerBox = (await header.boundingBox())!;
      const heroBox = (await page.getByTestId("hero-carousel").boundingBox())!;
      expect(heroBox.y).toBeCloseTo(headerBox.y, 0);

      await page.mouse.wheel(0, 400);
      await expect(header).toHaveAttribute("data-scrolled", "true");
      await expect(header).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await expect(account).toHaveCSS("color", "rgb(30, 26, 26)");
      await expect(header).toHaveCSS("border-bottom-color", "rgb(236, 231, 228)");
      expect(Math.round((await header.boundingBox())!.y)).toBe(0);

      // Total CLS over load and the scroll above: nothing shifted, header, hero controls included.
      await page.waitForLoadState("load");
      const shifts = await page.evaluate(() => (window as unknown as { __shifts: { value: number; nodes: string }[] }).__shifts);
      expect(shifts).toEqual([]);
    });
  }

  for (const viewport of [
    { name: "390px", width: 390, height: 844 },
    { name: "1280px", width: 1280, height: 900 },
  ]) {
    test(`the hero scroll button sits on the hero's bottom edge and scrolls to the next section at ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");
      const button = page.getByRole("link", { name: "Gulir ke bagian berikutnya" });
      await expect(button).toBeVisible();
      const hero = (await page.getByTestId("hero-carousel").boundingBox())!;
      const box = (await button.boundingBox())!;
      expect(box.width).toBe(viewport.width >= 768 ? 56 : 48);
      expect(box.x + box.width / 2).toBeCloseTo(viewport.width / 2, 0);
      expect(box.y + box.height / 2).toBeCloseTo(hero.y + hero.height, 0);

      await button.click();
      const target = page.locator(`#${(await button.getAttribute("href"))!.slice(1)}`);
      await expect
        .poll(async () => {
          const top = (await target.boundingBox())!.y;
          const headerBottom = (await page.locator("header[data-site-header]").boundingBox())!.y + 56;
          return top >= headerBottom - 1 && top <= headerBottom + 4;
        })
        .toBe(true);
    });
  }

  test("a product page keeps the solid white header at the top", async ({ page }) => {
    await page.goto(`/products/${E2E_GALLERY_SLUG}`);
    const header = page.locator("header[data-site-header]");
    await expect(header).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(page.getByRole("link", { name: "Akun saya" })).toHaveCSS("color", "rgb(30, 26, 26)");
  });

  test("the open mobile menu turns the header solid white", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const header = page.locator("header[data-site-header]");
    await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.getByRole("button", { name: "Buka menu" }).click();
    await expect(header).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(page.getByRole("button", { name: "Tutup menu" })).toHaveCSS("color", "rgb(30, 26, 26)");
  });
});

test.describe("the homepage has exactly one h1", () => {
  test("the first slide's headline when it has one; a hidden h1 with the site title when it has none", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toBeVisible();

    const previous = await publishHeroSlides(request, { titlelessFirst: true });
    try {
      await page.goto("/");
      const h1 = page.locator("h1");
      await expect(h1).toHaveCount(1);
      await expect(h1).toHaveClass(/\bsr-only\b/); // in the accessibility tree, a 1px clipped box on screen
      expect((await h1.boundingBox())!.width).toBeLessThanOrEqual(1);
      expect((await h1.textContent())?.trim()).toBe(await page.title());
      // The visible slide headlines are all h2 now, and the text-less first slide shows no text block.
      await expect(page.locator('[data-testid="hero-slide"][data-active="true"] [data-testid="hero-text-block"]')).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 2 }).first()).toBeAttached();
    } finally {
      await restoreHero(request, previous);
    }
  });
});
