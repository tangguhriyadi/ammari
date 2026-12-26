import { describe, expect, test } from "vitest";
import {
  blogDisplayStatus,
  blogPostFieldsSchema,
  hasBlogBodyText,
  slugifyBlogTitle,
  truncateForPreview,
} from "./blog-schemas";

describe("slugifyBlogTitle", () => {
  test("Indonesian titles: lowercase, apostrophes dropped, punctuation to single hyphens", () => {
    expect(slugifyBlogTitle("Tips Memilih Gamis Syar'i untuk Busui!")).toBe("tips-memilih-gamis-syari-untuk-busui");
    expect(slugifyBlogTitle("  Gamis & Abaya: Panduan Ukuran (2026)  ")).toBe("gamis-abaya-panduan-ukuran-2026");
    expect(slugifyBlogTitle("Wudhu–friendly, nyaman—seharian")).toBe("wudhu-friendly-nyaman-seharian");
    expect(slugifyBlogTitle("Syar’i")).toBe("syari");
  });

  test("diacritics fold to ASCII", () => {
    expect(slugifyBlogTitle("Café Crème Brûlée")).toBe("cafe-creme-brulee");
  });

  test("long titles are cut at a word boundary within 80 characters", () => {
    const slug = slugifyBlogTitle("panduan ".repeat(20));
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug).toMatch(/^panduan(-panduan)+$/);
    expect(slugifyBlogTitle("a".repeat(100))).toBe("a".repeat(80));
  });

  test("a title of only symbols gives an empty slug (the form shows the slug error)", () => {
    expect(slugifyBlogTitle("!!! ???")).toBe("");
  });
});

describe("blogPostFieldsSchema", () => {
  const valid = { title: "Judul", slug: "judul-artikel", excerpt: "", bodyHtml: "", seoTitle: "", seoDescription: "", productIds: [] };

  test("trims, and turns empty SEO fields into null (storefront falls back)", () => {
    const parsed = blogPostFieldsSchema.parse({ ...valid, title: "  Judul  ", seoTitle: "  ", seoDescription: " Deskripsi " });
    expect(parsed).toMatchObject({ title: "Judul", seoTitle: null, seoDescription: "Deskripsi" });
  });

  test("limits: title 120, excerpt 200, SEO title 70, SEO description 160", () => {
    expect(blogPostFieldsSchema.safeParse({ ...valid, title: "x".repeat(121) }).success).toBe(false);
    expect(blogPostFieldsSchema.safeParse({ ...valid, title: "   " }).success).toBe(false);
    expect(blogPostFieldsSchema.safeParse({ ...valid, excerpt: "x".repeat(201) }).success).toBe(false);
    expect(blogPostFieldsSchema.safeParse({ ...valid, excerpt: "x".repeat(200) }).success).toBe(true);
    expect(blogPostFieldsSchema.safeParse({ ...valid, seoTitle: "x".repeat(71) }).success).toBe(false);
    expect(blogPostFieldsSchema.safeParse({ ...valid, seoDescription: "x".repeat(161) }).success).toBe(false);
  });

  test("slug must be valid", () => {
    for (const slug of ["Judul", "ju", "judul--artikel", "judul artikel", ""]) {
      expect(blogPostFieldsSchema.safeParse({ ...valid, slug }).success, slug).toBe(false);
    }
  });

  test("products: at most 4, no duplicates, uuids only", () => {
    const ids = ["0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a01", "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a02", "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a03", "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a04"];
    expect(blogPostFieldsSchema.safeParse({ ...valid, productIds: ids }).success).toBe(true);
    expect(blogPostFieldsSchema.safeParse({ ...valid, productIds: [...ids, "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a05"] }).success).toBe(false);
    expect(blogPostFieldsSchema.safeParse({ ...valid, productIds: [ids[0], ids[0]] }).success).toBe(false);
    expect(blogPostFieldsSchema.safeParse({ ...valid, productIds: ["bukan-uuid"] }).success).toBe(false);
  });
});

describe("blogDisplayStatus", () => {
  const now = new Date("2026-12-25T03:00:00Z");
  test("draft, scheduled (future date) and published (date reached, inclusive)", () => {
    expect(blogDisplayStatus("draft", null, now)).toBe("draft");
    expect(blogDisplayStatus("draft", new Date("2026-12-01T00:00:00Z"), now)).toBe("draft");
    expect(blogDisplayStatus("published", new Date("2026-12-26T00:00:00Z"), now)).toBe("scheduled");
    expect(blogDisplayStatus("published", now, now)).toBe("published");
    expect(blogDisplayStatus("published", new Date("2026-12-01T00:00:00Z"), now)).toBe("published");
  });
});

describe("hasBlogBodyText (the real-text publish check)", () => {
  test("empty editor output, whitespace and nbsp do not count", () => {
    for (const html of ["", "<p></p>", "<p> </p>", "<p>&nbsp;</p>", "<p> </p>", "<h2></h2><p><br /></p>", "<p>​</p>"]) {
      expect(hasBlogBodyText(html), JSON.stringify(html)).toBe(false);
    }
  });

  test("an image alone is not an article", () => {
    expect(hasBlogBodyText('<figure><img data-key="x" alt="Gamis" width="1" height="1" /></figure>')).toBe(false);
  });

  test("any real word counts", () => {
    expect(hasBlogBodyText("<p>Halo</p>")).toBe(true);
    expect(hasBlogBodyText("<ul><li>Satu</li></ul>")).toBe(true);
  });
});

describe("truncateForPreview", () => {
  test("keeps short text, cuts long text at a word with an ellipsis", () => {
    expect(truncateForPreview("  Judul   pendek ", 60)).toBe("Judul pendek");
    const long = truncateForPreview("kata ".repeat(30), 60);
    expect(long.endsWith(" …")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(62);
  });
});
