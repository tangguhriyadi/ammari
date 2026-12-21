// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { HeaderShell, useReportMenuOpen } from "./header-shell";

function MenuProbe() {
  useReportMenuOpen(true);
  return null;
}

function header() {
  return document.querySelector("header[data-site-header]") as HTMLElement;
}

async function scrollTo(y: number) {
  await act(async () => {
    Object.defineProperty(window, "scrollY", { value: y, configurable: true });
    window.dispatchEvent(new Event("scroll"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

beforeEach(() => {
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  vi.restoreAllMocks();
});

describe("HeaderShell", () => {
  test("is unscrolled at the top, scrolled past 16px, and unscrolled again back at the top", async () => {
    render(<HeaderShell>x</HeaderShell>);
    expect(header()).toHaveAttribute("data-scrolled", "false");
    await scrollTo(10);
    expect(header()).toHaveAttribute("data-scrolled", "false");
    await scrollTo(17);
    expect(header()).toHaveAttribute("data-scrolled", "true");
    await scrollTo(0);
    expect(header()).toHaveAttribute("data-scrolled", "false");
  });

  test("starts scrolled when the page is restored part-way down", () => {
    Object.defineProperty(window, "scrollY", { value: 400, configurable: true });
    render(<HeaderShell>x</HeaderShell>);
    expect(header()).toHaveAttribute("data-scrolled", "true");
  });

  test("an open menu marks the header, and closing it clears the mark", () => {
    const { rerender } = render(
      <HeaderShell>
        <MenuProbe />
      </HeaderShell>,
    );
    expect(header()).toHaveAttribute("data-menu-open", "true");
    rerender(<HeaderShell>nothing</HeaderShell>);
    expect(header()).toHaveAttribute("data-menu-open", "false");
  });

  test("stays sticky and keeps a solid white base (other pages never go transparent)", () => {
    render(<HeaderShell>x</HeaderShell>);
    expect(header().className).toMatch(/\bsticky\b/);
    expect(header().className).toMatch(/\bbg-bg\b/);
    expect(screen.getByText("x")).toBeTruthy();
  });
});

describe("header CSS", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");
  const transparent = 'body:has([data-hero-under-header]) .site-header:not([data-scrolled="true"]):not([data-menu-open="true"])';

  test("transparent only when the page has the hero, unscrolled and menu closed", () => {
    expect(css).toContain(`${transparent} {\n  background-color: transparent;`);
    expect(css).not.toMatch(/\n\.site-header:not\(/);
  });

  test("transitions colours in 250ms and drops them under reduced motion", () => {
    expect(css).toMatch(/\.site-header \{\s*transition:[^}]*250ms/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.site-header,[^}]*transition: none/);
  });

  test("white focus ring on the transparent header", () => {
    expect(css).toContain(`${transparent} :focus-visible {\n  outline-color: #fff;`);
  });
});
