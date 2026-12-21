// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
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

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

function entering(container: HTMLElement) {
  return [...container.querySelectorAll('[data-testid="hero-slide"]')].map((el) => ({
    media: el.querySelector(".hero-enter-media") !== null,
    text: el.querySelector(".hero-enter-text") !== null,
  }));
}

describe("HeroCarousel entrance transition", () => {
  test("only the active slide has the entrance classes, and they move with activation", () => {
    const { container } = render(<HeroCarousel slides={[slide("a", "Satu"), slide("b", "Dua")]} base="https://cdn.example.test" />);
    expect(entering(container)).toEqual([
      { media: true, text: true },
      { media: false, text: false },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Tampilkan slide 2 dari 2" }));
    expect(entering(container)).toEqual([
      { media: false, text: false },
      { media: true, text: true },
    ]);
    // Going back re-adds the class on the same node, which restarts the CSS animation.
    fireEvent.click(screen.getByRole("button", { name: "Tampilkan slide 1 dari 2" }));
    expect(entering(container)[0]).toEqual({ media: true, text: true });
  });

  test("the media wrapper clips (overflow hidden) and animates no opacity", () => {
    const { container } = render(<HeroCarousel slides={[slide("a", "Satu")]} base="https://cdn.example.test" />);
    const media = container.querySelector(".hero-enter-media")!;
    expect(media.parentElement!.className).toMatch(/\boverflow-hidden\b/);
    expect(within(media as HTMLElement).getByRole("img", { name: "Satu" })).toBeTruthy();
  });

  test("prefers-reduced-motion removes the animation in CSS", () => {
    const css = readFileSync(join(__dirname, "../../app/globals.css"), "utf8");
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\.hero-enter-media,\s*\.hero-enter-text \{([^}]*)\}/);
    expect(reduced?.[1]).toMatch(/animation:\s*none/);
    const mediaRule = css.match(/\.hero-enter-media \{([^}]*)\}/)![1]!;
    expect(mediaRule).not.toMatch(/opacity/);
  });

  test("the hero marks the page for the transparent header, pulls up under it, and has a click-through scrim", () => {
    const { container } = render(<HeroCarousel slides={[slide("a", "Satu")]} base="https://cdn.example.test" />);
    const section = screen.getByTestId("hero-carousel");
    expect(section).toHaveAttribute("data-hero-under-header");
    expect(section.className).toMatch(/(^|\s)-mt-14(\s|$)/);
    const scrim = container.querySelector('[data-testid="hero-header-scrim"]')!;
    expect(scrim.className).toMatch(/pointer-events-none/);
    expect(scrim.className).toMatch(/h-\[140px\]/);
  });
});
