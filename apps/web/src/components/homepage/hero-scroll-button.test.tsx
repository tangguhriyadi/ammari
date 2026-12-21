// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { HeroScrollButton } from "./hero-scroll-button";

afterEach(() => vi.unstubAllGlobals());

describe("HeroScrollButton", () => {
  test("renders a link to the next section with the Indonesian label", () => {
    render(<HeroScrollButton targetId="koleksi" />);
    const link = screen.getByRole("link", { name: "Gulir ke bagian berikutnya" });
    expect(link.getAttribute("href")).toBe("#koleksi");
  });

  test("is present in the server HTML", () => {
    expect(renderToString(<HeroScrollButton targetId="koleksi" />)).toContain('href="#koleksi"');
  });

  test("click smooth-scrolls to the target, or jumps when motion is reduced", () => {
    const scrollIntoView = vi.fn();
    const target = document.createElement("section");
    target.id = "koleksi";
    target.scrollIntoView = scrollIntoView;
    document.body.append(target);
    let reduced = false;
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduce"), media: query }));
    render(<HeroScrollButton targetId="koleksi" />);
    const link = screen.getByRole("link", { name: "Gulir ke bagian berikutnya" });
    fireEvent.click(link);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "smooth", block: "start" });
    reduced = true;
    fireEvent.click(link);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "auto", block: "start" });
    target.remove();
  });
});
