import { describe, expect, test, vi } from "vitest";
import { renderBlogBody } from "./blog-body";

const POST = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
const IMAGE = "5d2c8e4a-7b6f-4e1a-8c3d-9f0a1b2c3d4e";
const KEY = `content/blog/${POST}/${IMAGE}`;
const BASE = "https://cdn.test/bucket";

function figure(key: string, attrs = 'width="1200" height="800" data-sizes="400,800,1600"') {
  return `<figure><img data-key="${key}" alt="Gamis" ${attrs} /><figcaption>Busui</figcaption></figure>`;
}

describe("renderBlogBody images", () => {
  test("srcset carries the REAL variant widths: a 1200px-wide original has no 1600w candidate", () => {
    const out = renderBlogBody(figure(KEY), { storageBaseUrl: BASE, keyPrefix: "" });
    expect(out).toContain(`src="${BASE}/${KEY}/1600.webp"`);
    expect(out).toContain(`${BASE}/${KEY}/400.webp 400w`);
    expect(out).toContain(`${BASE}/${KEY}/800.webp 800w`);
    // The "1600" file is the 1200px original: the descriptor is its true width.
    expect(out).toContain(`${BASE}/${KEY}/1600.webp 1200w`);
    expect(out).not.toContain("1600w");
    expect(out).toContain('width="1200"');
    expect(out).toContain('height="800"');
    expect(out).toContain('loading="lazy"');
  });

  test("a portrait photo's variants are named by their long edge but described by their real width", () => {
    const out = renderBlogBody(figure(KEY, 'width="900" height="1200" data-sizes="400,800,1600"'), { storageBaseUrl: BASE, keyPrefix: "" });
    expect(out).toContain(`${BASE}/${KEY}/400.webp 300w`);
    expect(out).toContain(`${BASE}/${KEY}/800.webp 600w`);
    expect(out).toContain(`${BASE}/${KEY}/1600.webp 900w`);
  });

  test("the key prefix is this deploy's own: a dev key is refused on prod, a prod key on dev", () => {
    const refused = vi.fn();
    const onProd = renderBlogBody(`<p>a</p>${figure(`dev/${KEY}`)}`, { storageBaseUrl: BASE, keyPrefix: "", onRefusedImage: refused });
    expect(onProd).toBe("<p>a</p>");
    expect(refused).toHaveBeenCalledWith(`dev/${KEY}`);

    const onDev = renderBlogBody(`<p>a</p>${figure(KEY)}`, { storageBaseUrl: BASE, keyPrefix: "dev/", onRefusedImage: refused });
    expect(onDev).toBe("<p>a</p>");
    expect(refused).toHaveBeenCalledWith(KEY);

    expect(renderBlogBody(figure(`dev/${KEY}`), { storageBaseUrl: BASE, keyPrefix: "dev/" })).toContain(`${BASE}/dev/${KEY}/1600.webp`);
  });

  test("a foreign src in the stored body never reaches the page", () => {
    const out = renderBlogBody(`<img src="https://evil.test/p.png" alt="x" width="1" height="1" /><p>teks</p>`, { storageBaseUrl: BASE, keyPrefix: "" });
    expect(out).toBe("<p>teks</p>");
    expect(out).not.toContain("evil.test");
  });

  test("a figure with two photos renders both, and a very long alt and caption are kept whole", () => {
    const other = `content/blog/${POST}/6e3d9f5b-8c7a-4f2b-9d4e-0a1b2c3d4e5f`;
    const alt = "Gamis ".repeat(200).trim();
    const caption = "Keterangan panjang ".repeat(100).trim();
    const html = `<figure><img data-key="${KEY}" alt="${alt}" width="800" height="600" /><img data-key="${other}" alt="Foto kedua" width="800" height="600" /><figcaption>${caption}</figcaption></figure>`;
    const out = renderBlogBody(html, { storageBaseUrl: BASE, keyPrefix: "" });
    expect(out.match(/<img /g)).toHaveLength(2);
    expect(out).toContain(`alt="${alt}"`);
    expect(out).toContain(`<figcaption>${caption}</figcaption>`);
  });
});

describe("renderBlogBody links", () => {
  test("external links: rel=noopener and target=_blank; internal ones: neither", () => {
    const out = renderBlogBody('<p><a href="https://example.com/x">luar</a> <a href="/products/gamis">dalam</a></p>', { storageBaseUrl: BASE, keyPrefix: "" });
    expect(out).toContain('<a href="https://example.com/x" rel="noopener" target="_blank">luar</a>');
    expect(out).toContain('<a href="/products/gamis">dalam</a>');
  });
});
