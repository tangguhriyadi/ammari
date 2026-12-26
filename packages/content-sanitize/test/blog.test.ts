import { describe, expect, test } from "vitest";
import {
  BLOG_IMAGE_KEY_PATTERN,
  ContentTooLargeError,
  isAllowedBlogHref,
  MAX_BLOG_POST_HTML_LENGTH,
  sanitizeBlogPostHtml,
  sanitizeInfoPageHtml,
  sanitizeStorefrontDescriptionHtml,
} from "../src/index";

// docs/plans/blog.md §4.1: the blog's own, wider allowlist (h3, links, figures with key-only
// images). The description and info-page allowlists must not widen with it.

const POST = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
const IMAGE = "5d2c8e4a-7b6f-4e1a-8c3d-9f0a1b2c3d4e";
const KEY = `content/blog/${POST}/${IMAGE}`;
const IMG = `<img data-key="${KEY}" alt="Gamis hitam" width="1600" height="900" data-sizes="400,800,1600" />`;

describe("sanitizeBlogPostHtml: allowed shapes pass through", () => {
  test("headings h2/h3, paragraphs, marks, lists and br", () => {
    const html = "<h2>Memilih bahan</h2><h3>Katun rayon</h3><p>Bahan <strong>adem</strong> dan <em>jatuh</em>.<br />Baris dua</p><ul><li>Satu<ol><li>Dua</li></ol></li></ul>";
    expect(sanitizeBlogPostHtml(html)).toBe(html);
  });

  test("links: https, mailto and site-relative paths keep only href", () => {
    for (const href of ["https://ammari.id/products/gamis", "https://example.com/a?b=1#c", "mailto:ammariofc@gmail.com", "/products/gamis-basic", "/blog/tips?x=1#bagian"]) {
      const html = `<p>Lihat <a href="${href.replace(/&/g, "&amp;")}">di sini</a></p>`;
      expect(sanitizeBlogPostHtml(html)).toBe(html);
    }
  });

  test("a figure with a key-only image and a caption", () => {
    const html = `<figure>${IMG}<figcaption>Gamis <em>hitam</em> busui</figcaption></figure>`;
    expect(sanitizeBlogPostHtml(html)).toBe(html);
  });

  test("an image with the environment key prefix and without sizes", () => {
    const html = `<figure><img data-key="dev/${KEY}" alt="Gamis" width="800" height="1000" /></figure>`;
    expect(sanitizeBlogPostHtml(html)).toBe(html);
  });

  test("empty input is allowed (a new draft)", () => {
    expect(sanitizeBlogPostHtml("")).toBe("");
  });
});

describe("sanitizeBlogPostHtml: hostile or foreign input is neutralized", () => {
  test("script and style are removed with their contents", () => {
    expect(sanitizeBlogPostHtml("<p>Halo</p><script>alert(1)</script><style>p{}</style>")).toBe("<p>Halo</p>");
  });

  test("event handlers, class, style, id, target and rel never survive", () => {
    const out = sanitizeBlogPostHtml(
      `<p class="x" style="color:red" id="y" onclick="alert(1)">A <a href="https://example.com" target="_blank" rel="opener" onmouseover="alert(1)">b</a></p><h2 onclick="x">C</h2>`,
    );
    expect(out).toBe('<p>A <a href="https://example.com">b</a></p><h2>C</h2>');
  });

  test("dangerous or unsupported hrefs drop the link but keep its text", () => {
    for (const href of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java&#x09;script:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "vbscript:x",
      "http://example.com",
      "//evil.example",
      "/\\evil.example",
      "&#x2F;&#x2F;evil.example",
      "https://user:pass@evil.example",
      "https://",
      "relative/path",
      "../etc",
      "#bagian",
      "ftp://example.com",
      "https://exa mple.com",
      "",
    ]) {
      expect(sanitizeBlogPostHtml(`<p><a href="${href}">teks</a></p>`), href).toBe("<p>teks</p>");
    }
    expect(sanitizeBlogPostHtml("<p><a>tanpa href</a></p>")).toBe("<p>tanpa href</p>");
  });

  test("an image with a src, a foreign key, no alt or bad dimensions is dropped", () => {
    for (const img of [
      `<img src="https://evil.example/x.png" alt="x" width="1" height="1" />`,
      `<img data-key="products/${POST}/${IMAGE}" alt="Gamis" width="1600" height="900" />`,
      `<img data-key="content/hero/${IMAGE}" alt="Gamis" width="1600" height="900" />`,
      `<img data-key="${KEY}/../../x" alt="Gamis" width="1600" height="900" />`,
      `<img data-key="https://evil.example/${KEY}" alt="Gamis" width="1600" height="900" />`,
      `<img data-key="${KEY.toUpperCase()}" alt="Gamis" width="1600" height="900" />`,
      `<img data-key="${KEY}" width="1600" height="900" />`,
      `<img data-key="${KEY}" alt="   " width="1600" height="900" />`,
      `<img data-key="${KEY}" alt="Gamis" height="900" />`,
      `<img data-key="${KEY}" alt="Gamis" width="0" height="900" />`,
      `<img data-key="${KEY}" alt="Gamis" width="1600px" height="900" />`,
      `<img data-key="${KEY}" alt="Gamis" width="-5" height="900" />`,
    ]) {
      const out = sanitizeBlogPostHtml(`<p>Sebelum</p><figure>${img}</figure><p>Sesudah</p>`);
      expect(out, img).toBe("<p>Sebelum</p><p>Sesudah</p>");
    }
  });

  test("the src attribute is stripped even when the rest is valid, and bad sizes are dropped", () => {
    const out = sanitizeBlogPostHtml(`<figure><img data-key="${KEY}" alt="Gamis" width="1600" height="900" data-sizes="400,abc" src="https://evil.example/x.png" onerror="alert(1)" /></figure>`);
    expect(out).toBe(`<figure><img data-key="${KEY}" alt="Gamis" width="1600" height="900" /></figure>`);
  });

  test("a figure whose image was dropped goes away with its caption", () => {
    const out = sanitizeBlogPostHtml(`<figure><img src="x.png" alt="x" /><figcaption>Keterangan</figcaption></figure><p>Lanjut</p>`);
    expect(out).toBe("<p>Lanjut</p>");
  });

  test("other tags are unwrapped, keeping their text", () => {
    const out = sanitizeBlogPostHtml("<h1>Judul</h1><h4>Sub</h4><blockquote>Kutipan</blockquote><table><tr><td>Sel</td></tr></table><iframe src='https://evil.example'></iframe><p><u>garis</u></p>");
    expect(out).toBe("JudulSubKutipanSel<p>garis</p>");
  });

  test("attribute values are escaped on output", () => {
    const out = sanitizeBlogPostHtml(`<figure><img data-key="${KEY}" alt='"><script>alert(1)</script>' width="1" height="1" /></figure>`);
    expect(out).not.toMatch(/<script/);
    expect(out).toContain('alt="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
  });

  test("oversized input is rejected before parsing", () => {
    expect(() => sanitizeBlogPostHtml("a".repeat(MAX_BLOG_POST_HTML_LENGTH + 1))).toThrow(ContentTooLargeError);
    expect(sanitizeBlogPostHtml(`<p>${"a".repeat(MAX_BLOG_POST_HTML_LENGTH - 7)}</p>`)).toHaveLength(MAX_BLOG_POST_HTML_LENGTH);
  });

  test("sanitizing is idempotent (render-time re-sanitize never changes saved output)", () => {
    const html = `<h2>A</h2><p><a href="/blog/x">b</a></p><figure>${IMG}<figcaption>c</figcaption></figure>`;
    const once = sanitizeBlogPostHtml(html);
    expect(sanitizeBlogPostHtml(once)).toBe(once);
  });
});

describe("the other allowlists do not widen", () => {
  test("info pages still drop h3, links and images", () => {
    expect(sanitizeInfoPageHtml(`<h3>Sub</h3><p><a href="https://example.com">x</a></p><figure>${IMG}</figure>`)).toBe("Sub<p>x</p>");
  });

  test("the storefront description still drops headings and links", () => {
    expect(sanitizeStorefrontDescriptionHtml(`<h2>A</h2><p><a href="/x">b</a></p>`)).toBe("A<p>b</p>");
  });
});

describe("isAllowedBlogHref and BLOG_IMAGE_KEY_PATTERN", () => {
  test("href rules", () => {
    expect(isAllowedBlogHref(" https://ammari.id ")).toBe(true);
    expect(isAllowedBlogHref("HTTPS://AMMARI.ID")).toBe(true);
    expect(isAllowedBlogHref("mailto:")).toBe(false);
    expect(isAllowedBlogHref("/")).toBe(true);
  });

  test("key pattern", () => {
    const pattern = new RegExp(BLOG_IMAGE_KEY_PATTERN);
    expect(pattern.test(KEY)).toBe(true);
    expect(pattern.test(`dev/${KEY}`)).toBe(true);
    expect(pattern.test(`../${KEY}`)).toBe(false);
    expect(pattern.test(`${KEY}/1600.webp`)).toBe(false);
  });
});
