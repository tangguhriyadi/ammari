// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

// docs/plans/blog.md §6.1 / owner answer 2: the desktop centre nav ("KOLEKSI · BLOG") exists only
// while a post is live; with none, the centre stays empty as before.
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("./cart-link", () => ({ CartLink: () => null }));

const { Header } = await import("./header");

describe("Header centre nav", () => {
  test("no live post: no nav in the header at all on desktop (the mobile menu lives in its own component)", () => {
    render(<Header />);
    expect(screen.queryByRole("navigation", { name: "Navigasi utama" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Blog" })).toBeNull();
  });

  test("a live post: Koleksi · Blog, Blog pointing at /blog", () => {
    render(<Header showBlog />);
    const nav = screen.getByRole("navigation", { name: "Navigasi utama" });
    expect(within(nav).getByRole("link", { name: "Koleksi" })).toHaveAttribute("href", "/#koleksi");
    expect(within(nav).getByRole("link", { name: "Blog" })).toHaveAttribute("href", "/blog");
    expect(nav).toHaveTextContent(/Koleksi\s*·\s*Blog/);
  });
});
