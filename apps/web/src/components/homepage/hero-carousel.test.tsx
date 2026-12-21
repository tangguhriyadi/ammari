// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ResolvedHeroSlide } from "@/lib/content/homepage-resolve";
import { HeroCarousel } from "./hero-carousel";

function slide(id: string, title: string): ResolvedHeroSlide {
  return {
    id,
    title,
    eyebrow: null,
    subtitle: null,
    ctaLabel: null,
    ctaHref: "/",
    textPosition: "left",
    textTone: "dark",
    textColor: "default",
    image: { storageKey: `content/${id}`, altText: title, mobileStorageKey: null, width: 3000, height: 2000, mobileWidth: null, mobileHeight: null, sizes: [400, 800, 1600], mobileSizes: null },
    video: null,
  } as unknown as ResolvedHeroSlide;
}

let reduced = false;
let imageReady = true;
let decodeResolvers: Array<() => void> = [];

beforeEach(() => {
  reduced = false;
  imageReady = true;
  decodeResolvers = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Object.defineProperty(HTMLImageElement.prototype, "complete", { configurable: true, get: () => imageReady });
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => (imageReady ? 800 : 0) });
  Object.defineProperty(HTMLImageElement.prototype, "decode", {
    configurable: true,
    value: () => new Promise<void>((resolve) => decodeResolvers.push(resolve)),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const slides = () => [slide("a", "Satu"), slide("b", "Dua")];
const base = "https://cdn.example.test";
const phases = (container: HTMLElement) => [...container.querySelectorAll('[data-testid="hero-slide"]')].map((el) => el.getAttribute("data-entrance"));
const flush = () => act(async () => {});
const finishDecode = () => act(async () => decodeResolvers.splice(0).forEach((resolve) => resolve()));

describe("HeroCarousel entrance transition", () => {
  test("the server HTML carries no entrance state, so a no-JS visitor sees the plain image", () => {
    expect(renderToString(<HeroCarousel slides={slides()} base={base} />)).not.toContain("data-entrance");
  });

  test("starts only once the active slide's image is decoded; inactive slides stay out of it", async () => {
    const { container } = render(<HeroCarousel slides={slides()} base={base} />);
    await flush();
    expect(phases(container)).toEqual(["pending", null]);
    await finishDecode();
    expect(phases(container)).toEqual(["run", null]);
  });

  test("an image that is not loaded yet starts on its load event", async () => {
    imageReady = false;
    const { container } = render(<HeroCarousel slides={slides()} base={base} />);
    await flush();
    expect(phases(container)[0]).toBe("pending");
    imageReady = true;
    await act(async () => {
      fireEvent.load(container.querySelector("img")!);
    });
    await finishDecode();
    expect(phases(container)[0]).toBe("run");
  });

  test("starts anyway after 2.5 s when the media never becomes ready", async () => {
    vi.useFakeTimers();
    imageReady = false;
    const { container } = render(<HeroCarousel slides={slides()} base={base} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2400);
    });
    expect(phases(container)[0]).toBe("pending");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(phases(container)[0]).toBe("run");
  });

  test("a newly activated slide restarts its own entrance; the old one is cleared", async () => {
    const { container } = render(<HeroCarousel slides={slides()} base={base} />);
    await flush();
    await finishDecode();
    fireEvent.click(screen.getByRole("button", { name: "Tampilkan slide 2 dari 2" }));
    await flush();
    expect(phases(container)).toEqual([null, "pending"]);
    await finishDecode();
    expect(phases(container)).toEqual([null, "run"]);
    fireEvent.click(screen.getByRole("button", { name: "Tampilkan slide 1 dari 2" }));
    await flush();
    expect(phases(container)).toEqual(["pending", null]);
  });

  test("autoplay counts 6 s from when the entrance starts, not from the activation", async () => {
    vi.useFakeTimers();
    imageReady = false;
    render(<HeroCarousel slides={slides()} base={base} />);
    const carousel = screen.getByTestId("hero-carousel");
    // The entrance starts at 2.5 s (safety timeout), so the first advance is due near 8.5 s;
    // a clock counted from activation would have advanced at 6 s.
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(2600);
    await advance(5800); // 8.4 s
    expect(carousel).toHaveAttribute("data-index", "0");
    await advance(400); // 8.8 s
    expect(carousel).toHaveAttribute("data-index", "1");
  });

  test("prefers-reduced-motion: no entrance state at all, and the clock is not held back", async () => {
    reduced = true;
    const { container } = render(<HeroCarousel slides={slides()} base={base} />);
    await flush();
    expect(phases(container)).toEqual([null, null]);
  });

  test("the media wrapper clips (overflow hidden) and animates no opacity", () => {
    const { container } = render(<HeroCarousel slides={[slide("a", "Satu")]} base={base} />);
    const media = container.querySelector(".hero-media-layer")!;
    expect(media.parentElement!.className).toMatch(/\boverflow-hidden\b/);
    expect(within(media as HTMLElement).getByRole("img", { name: "Satu" })).toBeTruthy();
    expect(screen.getByTestId("hero-carousel").className).toMatch(/\bbg-black\b/);
  });

  test("the hero marks the page for the transparent header, pulls up under it, and has a click-through scrim", () => {
    const { container } = render(<HeroCarousel slides={[slide("a", "Satu")]} base={base} />);
    const section = screen.getByTestId("hero-carousel");
    expect(section).toHaveAttribute("data-hero-under-header");
    expect(section.className).toMatch(/(^|\s)-mt-14(\s|$)/);
    const scrim = container.querySelector('[data-testid="hero-header-scrim"]')!;
    expect(scrim.className).toMatch(/pointer-events-none/);
    expect(scrim.className).toMatch(/h-\[140px\]/);
  });
});

describe("hero entrance CSS", () => {
  const css = readFileSync(join(__dirname, "../../app/globals.css"), "utf8");
  const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/[[\]().*"=]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

  test("media: 1.15 / 0.4 to rest over 2000ms, ease cubic-bezier(0.25, 0.46, 0.45, 0.94), transform and filter only", () => {
    expect(rule('[data-entrance="pending"] .hero-media-layer')).toMatch(/scale\(1\.15\)[\s\S]*brightness\(0\.4\)/);
    const run = rule('[data-entrance="run"] .hero-media-layer');
    expect(run).toMatch(/animation: hero-media-in 2000ms cubic-bezier\(0\.25, 0\.46, 0\.45, 0\.94\)/);
    expect(css.match(/@keyframes hero-media-in \{[\s\S]*?\n\}\n/)![0]).not.toMatch(/opacity/);
  });

  test("text: rises 16px over 900ms, 600ms after the media starts", () => {
    expect(rule('[data-entrance="run"] .hero-text-layer')).toMatch(/hero-text-in 900ms cubic-bezier\(0\.215, 0\.61, 0\.355, 1\) 600ms/);
    expect(rule('[data-entrance="pending"] .hero-text-layer')).toMatch(/translateY\(16px\)/);
  });

  test("prefers-reduced-motion removes animation and start state", () => {
    const reducedBlock = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\[data-entrance\] \.hero-media-layer,\s*\[data-entrance\] \.hero-text-layer \{([^}]*)\}/)?.[1] ?? "";
    expect(reducedBlock).toMatch(/animation: none/);
    expect(reducedBlock).toMatch(/filter: none/);
    expect(reducedBlock).toMatch(/opacity: 1/);
  });
});
