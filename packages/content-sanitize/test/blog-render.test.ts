import { describe, expect, test } from "vitest";
import { isBlogImageKeyUnderPrefix, renderBlogPostHtml, type BlogImageResolver } from "../src/index";

// docs/plans/blog.md §6.1 body render (S4): sanitize again, then turn each key-only image into a real
// <img> through the caller's resolver and set link rel/target. Never trusts the stored html.

const POST = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
const IMAGE = "5d2c8e4a-7b6f-4e1a-8c3d-9f0a1b2c3d4e";
const IMAGE_B = "6e3d9f5b-8c7a-4f2b-9d4e-0a1b2c3d4e5f";
const KEY = `content/blog/${POST}/${IMAGE}`;

const resolveAll: BlogImageResolver = ({ key }) => ({
  src: `https://cdn.test/${key}/1600.webp`,
  srcset: `https://cdn.test/${key}/800.webp 800w, https://cdn.test/${key}/1600.webp 1600w`,
  sizes: "(min-width: 720px) 680px, 100vw",
});

describe("isBlogImageKeyUnderPrefix", () => {
  test("only this deploy's own prefix, and nothing between the prefix and content/blog", () => {
    expect(isBlogImageKeyUnderPrefix(KEY, "")).toBe(true);
    expect(isBlogImageKeyUnderPrefix(`dev/${KEY}`, "dev/")).toBe(true);
    expect(isBlogImageKeyUnderPrefix(`dev/${KEY}`, "")).toBe(false); // a dev key on prod
    expect(isBlogImageKeyUnderPrefix(KEY, "dev/")).toBe(false); // a prod key on dev
    expect(isBlogImageKeyUnderPrefix(`prod/dev/${KEY}`, "dev/")).toBe(false);
    expect(isBlogImageKeyUnderPrefix(`dev/extra/${KEY}`, "dev/")).toBe(false);
    expect(isBlogImageKeyUnderPrefix(`content/blog/${POST}/not-a-uuid`, "")).toBe(false);
    expect(isBlogImageKeyUnderPrefix(`${KEY}/400.webp`, "")).toBe(false);
  });
});

describe("renderBlogPostHtml", () => {
  test("an image becomes src/srcset/sizes with width, height, lazy and async decoding", () => {
    const html = `<figure><img data-key="${KEY}" alt="Gamis hitam" width="1600" height="900" data-sizes="400,800,1600" /><figcaption>Busui</figcaption></figure>`;
    const out = renderBlogPostHtml(html, { resolveImage: resolveAll });
    expect(out).toContain(`src="https://cdn.test/${KEY}/1600.webp"`);
    expect(out).toContain("srcset=");
    expect(out).toContain('sizes="(min-width: 720px) 680px, 100vw"');
    expect(out).toContain('width="1600"');
    expect(out).toContain('height="900"');
    expect(out).toContain('loading="lazy"');
    expect(out).toContain('decoding="async"');
    expect(out).toContain('alt="Gamis hitam"');
    expect(out).toContain("<figcaption>Busui</figcaption>");
    expect(out).not.toContain("data-key");
  });

  test("the resolver receives the parsed values, with null sizes when absent", () => {
    const seen: unknown[] = [];
    renderBlogPostHtml(
      `<figure><img data-key="${KEY}" alt="a" width="800" height="1000" data-sizes="400,800" /><img data-key="${KEY}" alt="b" width="10" height="20" /></figure>`,
      {
        resolveImage: (image) => {
          seen.push(image);
          return resolveAll(image);
        },
      },
    );
    expect(seen).toEqual([
      { key: KEY, alt: "a", width: 800, height: 1000, sizes: [400, 800] },
      { key: KEY, alt: "b", width: 10, height: 20, sizes: null },
    ]);
  });

  test("a figure may hold several images; each is rendered", () => {
    const html = `<figure><img data-key="${KEY}" alt="satu" width="800" height="600" /><img data-key="content/blog/${POST}/${IMAGE_B}" alt="dua" width="800" height="600" /><figcaption>Dua foto</figcaption></figure>`;
    const out = renderBlogPostHtml(html, { resolveImage: resolveAll });
    expect(out.match(/<img /g)).toHaveLength(2);
    expect(out).toContain("<figcaption>Dua foto</figcaption>");
  });

  test("an image the resolver refuses is dropped, and a figure left empty goes with its caption", () => {
    const html = `<p>Teks</p><figure><img data-key="${KEY}" alt="x" width="800" height="600" /><figcaption>Hilang</figcaption></figure>`;
    const out = renderBlogPostHtml(html, { resolveImage: () => null });
    expect(out).toBe("<p>Teks</p>");
  });

  test("a figure keeps its other image when only one is refused", () => {
    const html = `<figure><img data-key="${KEY}" alt="ok" width="800" height="600" /><img data-key="content/blog/${POST}/${IMAGE_B}" alt="no" width="800" height="600" /></figure>`;
    const out = renderBlogPostHtml(html, { resolveImage: (image) => (image.alt === "ok" ? resolveAll(image) : null) });
    expect(out.match(/<img /g)).toHaveLength(1);
    expect(out).toContain('alt="ok"');
  });

  test("external https links open in a new tab with rel=noopener; the href is kept", () => {
    const out = renderBlogPostHtml('<p><a href="https://example.com/a?b=1&amp;c=2">luar</a></p>', { resolveImage: resolveAll });
    expect(out).toBe('<p><a href="https://example.com/a?b=1&amp;c=2" rel="noopener" target="_blank">luar</a></p>');
  });

  test("site-relative and mailto links get no rel or target", () => {
    const out = renderBlogPostHtml('<p><a href="/products/gamis">dalam</a> <a href="mailto:a@b.co">surel</a></p>', { resolveImage: resolveAll });
    expect(out).toBe('<p><a href="/products/gamis">dalam</a> <a href="mailto:a@b.co">surel</a></p>');
  });

  test("rel and target in the stored html are never trusted", () => {
    const out = renderBlogPostHtml('<p><a href="/blog/x" rel="opener" target="_self">a</a><a href="https://e.co" target="_top" rel="nofollow">b</a></p>', { resolveImage: resolveAll });
    expect(out).toBe('<p><a href="/blog/x">a</a><a href="https://e.co" rel="noopener" target="_blank">b</a></p>');
  });

  test("script, event handlers, javascript: links and foreign img src are still stripped", () => {
    const html = `<p onclick="x()">a<script>alert(1)</script><a href="javascript:alert(1)">b</a></p><img src="https://evil.test/p.png" alt="x" width="1" height="1" />`;
    const out = renderBlogPostHtml(html, { resolveImage: resolveAll });
    expect(out).toBe("<p>ab</p>");
  });

  test("very long alt text and captions survive untruncated", () => {
    const alt = "Gamis ".repeat(300).trim();
    const caption = "Keterangan ".repeat(400).trim();
    const out = renderBlogPostHtml(`<figure><img data-key="${KEY}" alt="${alt}" width="800" height="600" /><figcaption>${caption}</figcaption></figure>`, { resolveImage: resolveAll });
    expect(out).toContain(`alt="${alt}"`);
    expect(out).toContain(`<figcaption>${caption}</figcaption>`);
  });

  test("an image with non-numeric dimensions or sizes is dropped, never rendered as NaN", () => {
    const sloppy = (attrs: string) => renderBlogPostHtml(`<figure><img data-key="${KEY}" alt="a" ${attrs} /></figure>`, { resolveImage: resolveAll });
    expect(sloppy('width="800" height="600" data-sizes="400,800"')).toContain("<img");
    expect(sloppy('width="0" height="600"')).not.toContain("NaN");
  });

  test("an oversize body is refused like the sanitizer does", () => {
    expect(() => renderBlogPostHtml("a".repeat(200_001), { resolveImage: resolveAll })).toThrow();
  });
});
