import { describe, expect, test } from "vitest";
import { buildLlmsTxt, DEFAULT_LLMS_REASONS, infoPageSummary, LLMS_BLOG_LIMIT, type LlmsTxtInput, type LlmsTxtProduct } from "./llms-txt";

const ORIGIN = "https://ammari.id";

const AIRA: LlmsTxtProduct = {
  name: "Gamis Aira",
  url: `${ORIGIN}/products/gamis-aira`,
  price: 229_000,
  listPrice: 269_000,
  colors: [
    { name: "Beige", available: true },
    { name: "Hitam", available: false },
  ],
  sizes: ["S", "M", "L"],
  soldOut: false,
  highlights: ["Bahan sejuk", "Tidak menerawang"],
  descriptionHtml: "<ul><li>Bahan: Ceruty Babydoll</li><li>Busui friendly</li><li>Wudhu friendly</li><li>Dikirim Dari Bandung</li></ul>",
};

const HAURA: LlmsTxtProduct = {
  name: "Haura [Dress]",
  url: `${ORIGIN}/products/haura-dress`,
  price: 199_000,
  listPrice: null,
  colors: [{ name: "Sage", available: false }],
  sizes: [],
  soldOut: true,
  highlights: [],
  descriptionHtml: null,
};

const INPUT: LlmsTxtInput = {
  origin: ORIGIN,
  products: [AIRA, HAURA],
  reasons: [
    { title: "Desain Syar'i", text: "Menutup aurat." },
    { title: "Bahan Premium", text: "Adem. Dikirim dari Bandung setiap hari." },
  ],
  shoppingPages: [
    { path: "/how-to-order", title: "Cara pemesanan", bodyHtml: "<p>Pilih produk, ukuran, lalu <strong>bayar</strong> lewat QRIS atau virtual account.</p><p>Kedua.</p>" },
    { path: "/shipping", title: "Pengiriman", bodyHtml: "<p>Paket dikirim dari Bandung.</p><p>Dikirim ke seluruh Indonesia lewat kurir reguler.</p>" },
    { path: "/returns-exchange", title: "Pengembalian & penukaran", bodyHtml: null },
  ],
  policyPages: [
    { path: "/privacy-policy", title: "Kebijakan privasi" },
    { path: "/terms-of-service", title: "Syarat & ketentuan" },
  ],
  whatsappNumber: "6281234567890",
  supportEmail: "halo@ammari.id",
};

describe("buildLlmsTxt", () => {
  const text = buildLlmsTxt(INPUT);

  test("llmstxt.org layout: H1, blockquote summary, then the sections in order", () => {
    expect(text.startsWith("# Ammari\n\n> Ammari adalah brand gamis syar'i dan abaya asal Indonesia.")).toBe(true);
    expect(text).toContain("nyaman dipakai seharian, dengan harga terjangkau. Dijual di");
    expect(text).toContain("Dijual di ammari.id, TikTok Shop, dan Shopee.");
    expect(text).toContain("Mata uang: Rupiah (IDR). Pengiriman ke seluruh Indonesia.");
    const headings = text.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toEqual(["## Produk", "## Keunggulan", "## Cara belanja", "## Kontak", "## Kebijakan"]);
  });

  test("a product line has its link, price (with the normal price while discounted), colours, sizes, stock and highlights", () => {
    const line = text.split("\n").find((l) => l.startsWith("- [Gamis Aira]"));
    expect(line).toBe(
      "- [Gamis Aira](https://ammari.id/products/gamis-aira): Rp229.000 (harga normal Rp269.000). Warna: Beige, Hitam (habis). " +
        "Ukuran: S, M, L. Stok: tersedia. Keunggulan: Bahan sejuk, Tidak menerawang. Detail: Bahan: Ceruty Babydoll; Busui friendly; Wudhu friendly.",
    );
  });

  test("a sold-out product is listed and marked sold out; all size and bracketed names are handled", () => {
    expect(text).toContain("- [Haura \\[Dress\\]](https://ammari.id/products/haura-dress): Rp199.000. Warna: Sage (habis). Ukuran: All Size. Stok: habis (sold out).");
  });

  test("a price range is shown when variant prices differ", () => {
    const ranged = buildLlmsTxt({ ...INPUT, products: [{ ...AIRA, priceRange: { min: 229_000, max: 249_000 } }] });
    expect(ranged).toContain("): Rp229.000–Rp249.000. Warna:");
  });

  test("never names the shipping origin city or the payment gateway", () => {
    const leaky = buildLlmsTxt({
      ...INPUT,
      products: [{ ...AIRA, descriptionHtml: "<p>Gamis adem</p><p>Pembayaran via Midtrans</p><p>Dikirim dari: Kota Bandung</p>" }],
    });
    for (const output of [text, leaky]) {
      expect(output).not.toMatch(/bandung/i);
      expect(output).not.toMatch(/midtrans/i);
      expect(output).not.toMatch(/dikirim\s+dari/i);
    }
    expect(leaky).toContain("Detail: Gamis adem.");
  });

  test("shopping links carry the first paragraph as plain text, skipping one that names the city", () => {
    expect(text).toContain("- [Cara pemesanan](https://ammari.id/how-to-order): Pilih produk, ukuran, lalu bayar lewat QRIS atau virtual account.");
    expect(text).toContain("- [Pengiriman](https://ammari.id/shipping): Dikirim ke seluruh Indonesia lewat kurir reguler.");
    expect(text).toContain("- [Pengembalian & penukaran](https://ammari.id/returns-exchange)\n");
  });

  test("contact comes from store settings; the section is left out when neither is set", () => {
    expect(text).toContain("- WhatsApp: [+62 812 3456 7890](https://wa.me/6281234567890)");
    expect(text).toContain("- Email: [halo@ammari.id](mailto:halo@ammari.id)");
    expect(buildLlmsTxt({ ...INPUT, whatsappNumber: null, supportEmail: null })).not.toContain("## Kontak");
  });

  test("reasons come from the homepage, with forbidden sentences dropped; defaults when none are published", () => {
    expect(text).toContain("- Desain Syar'i: Menutup aurat.");
    expect(text).toContain("- Bahan Premium: Adem.");
    const defaults = buildLlmsTxt({ ...INPUT, reasons: [] });
    for (const reason of DEFAULT_LLMS_REASONS) expect(defaults).toContain(`- ${reason.title}: ${reason.text}`);
    expect(DEFAULT_LLMS_REASONS).toHaveLength(4);
  });

  test("policy links and an empty catalog", () => {
    expect(text).toContain("## Kebijakan\n\n- [Kebijakan privasi](https://ammari.id/privacy-policy)\n- [Syarat & ketentuan](https://ammari.id/terms-of-service)\n");
    expect(buildLlmsTxt({ ...INPUT, products: [] })).toContain("## Produk\n\nBelum ada produk yang ditampilkan.");
  });
});

describe("infoPageSummary", () => {
  test("null for an unpublished page or one with nothing safe to say", () => {
    expect(infoPageSummary(null)).toBeNull();
    expect(infoPageSummary("<p>Gudang kami di Bandung.</p>")).toBeNull();
  });

  test("skips a leading \"Terakhir diperbarui\" line and uses the first real sentence", () => {
    expect(infoPageSummary("<p>Terakhir diperbarui: 1 Desember 2026</p><p>Retur diterima 7 hari.</p>")).toBe("Retur diterima 7 hari.");
    expect(infoPageSummary("<p>Terakhir diperbarui: 1 Desember 2026</p>")).toBeNull();
  });

  test("a long first paragraph is cut at a word", () => {
    const summary = infoPageSummary(`<p>${"kata ".repeat(80)}</p>`);
    expect(summary!.length).toBeLessThanOrEqual(200);
    expect(summary!.endsWith("…")).toBe(true);
  });
});

describe("buildLlmsTxt blog section", () => {
  const post = (n: number, excerpt = `Ringkasan ${n}`) => ({ title: `Artikel ${n}`, url: `${ORIGIN}/blog/artikel-${n}`, excerpt });

  test("no live post: no Blog section", () => {
    expect(buildLlmsTxt(INPUT)).not.toContain("## Blog");
    expect(buildLlmsTxt({ ...INPUT, blogPosts: [] })).not.toContain("## Blog");
  });

  test("lists title, URL and excerpt, newest first, at most LLMS_BLOG_LIMIT", () => {
    const text = buildLlmsTxt({ ...INPUT, blogPosts: Array.from({ length: LLMS_BLOG_LIMIT + 3 }, (_, i) => post(i + 1)) });
    expect(text).toContain("## Blog");
    expect(text).toContain(`- [Artikel 1](${ORIGIN}/blog/artikel-1): Ringkasan 1`);
    expect(text.match(/\]\(https:\/\/ammari\.id\/blog\/artikel-/g)).toHaveLength(LLMS_BLOG_LIMIT);
    expect(text).not.toContain(`Artikel ${LLMS_BLOG_LIMIT + 1}]`);
  });

  test("an excerpt naming the origin city is dropped, the link stays", () => {
    const text = buildLlmsTxt({ ...INPUT, blogPosts: [post(1, "Dikirim dari Bandung setiap hari")] });
    expect(text).toContain(`- [Artikel 1](${ORIGIN}/blog/artikel-1)\n`);
    expect(text).not.toMatch(/Bandung setiap hari/);
  });
});

