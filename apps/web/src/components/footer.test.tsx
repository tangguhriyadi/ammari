// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { Footer } from "./footer";

const CONTACT = { whatsappNumber: null, supportEmail: null, businessAddress: null };

describe("Footer Blog link", () => {
  test("absent while no post is live", () => {
    render(<Footer contact={CONTACT} />);
    expect(screen.queryByRole("link", { name: "Blog" })).toBeNull();
  });

  test("present, after Tentang/FAQ and before the help pages, once a post is live", () => {
    render(<Footer contact={CONTACT} publishedExtraPages={["about", "faq"]} showBlog />);
    const links = [...screen.getByRole("navigation", { name: "Tautan bantuan" }).querySelectorAll("a")].map((link) => link.textContent);
    expect(links.slice(0, 4)).toEqual(["Tentang Ammari", "FAQ", "Blog", "Cara pemesanan"]);
    expect(screen.getByRole("link", { name: "Blog" })).toHaveAttribute("href", "/blog");
  });
});
