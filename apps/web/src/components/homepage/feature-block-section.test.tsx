// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vitest";
import type { PricedProductTile } from "@/lib/content/storefront-price";
import type { ResolvedFeatureBlock } from "@/lib/content/homepage-resolve";
import { FeatureBlockSection } from "./feature-block-section";

const linkedProduct: PricedProductTile = {
  productId: "p1",
  fabricColorId: null,
  name: "Haura Dress",
  slug: "haura-dress",
  price: { listPrice: 269_000, unitPrice: 269_000, discounted: false, percentOff: null },
  colorName: "Taupe",
  colorCount: 1,
  soldOut: false,
  image: null,
};

function block(overrides: Partial<ResolvedFeatureBlock> = {}): ResolvedFeatureBlock {
  return {
    title: "Haura Dress",
    subtitle: "Koleksi terbaru",
    ctaLabel: "LIHAT",
    image: { storageKey: "content/feature", altText: "Haura Dress", mobileStorageKey: null, width: 3000, height: 3000, mobileWidth: null, mobileHeight: null, sizes: [400, 800, 1600, 2400], mobileSizes: null },
    linkedProduct,
    href: "/products/haura-dress?color=c1",
    ...overrides,
  };
}

beforeEach(() => {
  process.env.STORAGE_PUBLIC_BASE_URL = "https://cdn.example.test";
});

describe("FeatureBlockSection image link", () => {
  test("the image links to exactly the button's href", () => {
    const { container } = render(<FeatureBlockSection block={block()} />);
    const button = screen.getByRole("link", { name: "LIHAT" });
    const imageLink = screen.getByTestId("feature-block-image-link");
    expect(button).toHaveAttribute("href", "/products/haura-dress?color=c1");
    expect(imageLink.getAttribute("href")).toBe(button.getAttribute("href"));
    expect(imageLink.getAttribute("target")).toBe(button.getAttribute("target"));
    expect(imageLink.getAttribute("rel")).toBe(button.getAttribute("rel"));
    expect(container.querySelectorAll("a")).toHaveLength(2);
  });

  test("the image link is out of the tab order and hidden from assistive tech, so the button is the only accessible link", () => {
    render(<FeatureBlockSection block={block()} />);
    const imageLink = screen.getByTestId("feature-block-image-link");
    expect(imageLink).toHaveAttribute("tabindex", "-1");
    expect(imageLink).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  test("with no button link, nothing is clickable", () => {
    const { container } = render(<FeatureBlockSection block={block({ href: "" })} />);
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(container.querySelector("img")).not.toBeNull();
  });
});

describe("FeatureBlockSection image", () => {
  test("is a lazy srcset image over only the variants that exist, sized for the cover crop", () => {
    const { container } = render(<FeatureBlockSection block={block()} />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("srcset")).toBe(
      "https://cdn.example.test/content/feature/400.webp 400w, https://cdn.example.test/content/feature/800.webp 800w, " +
        "https://cdn.example.test/content/feature/1600.webp 1600w, https://cdn.example.test/content/feature/2400.webp 2400w",
    );
    // 1:1 photo in a 600px-tall box: on a phone it renders 600px wide, not 100vw.
    expect(img.getAttribute("sizes")).toBe("max(100vw, 600px)");
    expect(img.getAttribute("width")).toBe("3000");
    expect(img.getAttribute("height")).toBe("3000");
  });

  test("an image uploaded before retina variants existed keeps the three base widths", () => {
    const { container } = render(<FeatureBlockSection block={block({ image: { ...block().image!, sizes: null } })} />);
    expect(container.querySelector("img")!.getAttribute("srcset")).not.toContain("2400");
  });

  test("without a phone image there is no <source>: one image at every width (unchanged)", () => {
    const { container } = render(<FeatureBlockSection block={block()} />);
    expect(container.querySelectorAll("picture source")).toHaveLength(0);
  });

  test("with a phone image: the desktop image is a <source> from md, the phone image is the <img>, each with its own sizes", () => {
    const image = { ...block().image!, mobileStorageKey: "content/feature-m", mobileWidth: 1200, mobileHeight: 1600, mobileSizes: [400, 800, 1600] };
    const { container } = render(<FeatureBlockSection block={block({ image })} />);
    const source = container.querySelector("picture source")!;
    expect(source.getAttribute("media")).toBe("(min-width: 768px)");
    expect(source.getAttribute("srcset")).toContain("content/feature/2400.webp 2400w");
    expect(source.getAttribute("sizes")).toBe("max(100vw, 600px)");
    const img = container.querySelector("picture img")!;
    expect(img.getAttribute("src")).toBe("https://cdn.example.test/content/feature-m/1600.webp");
    expect(img.getAttribute("srcset")).toBe(
      "https://cdn.example.test/content/feature-m/400.webp 300w, https://cdn.example.test/content/feature-m/800.webp 600w, https://cdn.example.test/content/feature-m/1600.webp 1200w",
    );
    expect(img.getAttribute("sizes")).toBe("max(100vw, 450px)");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("width")).toBe("1200");
    expect(img.getAttribute("height")).toBe("1600");
  });
});
