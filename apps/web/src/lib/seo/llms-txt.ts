import { formatPriceIdr } from "@/lib/format";
import { formatWhatsappNumber } from "@/lib/whatsapp";
import { htmlToPlainText, truncateAtWord } from "./text";

// /llms.txt (https://llmstxt.org): "# Ammari", a "> summary", then sections of links. Pure: the
// route handler (app/llms.txt/route.ts) reads the data, this only formats it, so every rule below
// is unit-tested without a DB.
//
// Storefront hard rules (docs/design/storefront.md §2) apply here too: never the payment gateway's
// name, never the shipping origin city (no "Dikirim dari ..."), Indonesian copy, no stock counts.

export interface LlmsTxtProduct {
  name: string;
  /** Absolute canonical URL. */
  url: string;
  /** Whole rupiah charged right now. */
  price: number;
  /** The normal price, only while a product discount is active. */
  listPrice: number | null;
  /** Lowest and highest variant price when they differ (the storefront prices per product today,
   * so this is normally absent). */
  priceRange?: { min: number; max: number } | null;
  colors: readonly { name: string; available: boolean }[];
  /** Size-chart order; empty for an all-size product. */
  sizes: readonly string[];
  soldOut: boolean;
  /** Product highlight labels (products.highlights). */
  highlights: readonly string[];
  /** The storefront description, sanitized HTML; its lines become the product's short notes. */
  descriptionHtml: string | null;
}

export interface LlmsTxtReason {
  title: string;
  text: string;
}

export interface LlmsTxtInfoPage {
  path: string;
  title: string;
  /** Published, sanitized HTML; null while the page is still unpublished. */
  bodyHtml: string | null;
}

export interface LlmsTxtBlogPost {
  title: string;
  /** Absolute canonical URL. */
  url: string;
  excerpt: string;
}

/** How many of the newest live posts /llms.txt lists. */
export const LLMS_BLOG_LIMIT = 20;

export interface LlmsTxtInput {
  origin: string;
  products: readonly LlmsTxtProduct[];
  /** "Kenapa Ammari" points from the published homepage; empty = DEFAULT_LLMS_REASONS. */
  reasons: readonly LlmsTxtReason[];
  /** /how-to-order, /shipping, /returns-exchange, in that order. */
  shoppingPages: readonly LlmsTxtInfoPage[];
  /** /privacy-policy, /terms-of-service. */
  policyPages: readonly { path: string; title: string }[];
  /** /about, only while published (it is a 404 before that): its first paragraph is the summary. */
  aboutPage?: LlmsTxtInfoPage | null;
  /** Live blog posts, newest first; only the first LLMS_BLOG_LIMIT are written. Empty = no Blog section. */
  blogPosts?: readonly LlmsTxtBlogPost[];
  /** The published /faq list, plain text; absent or empty = no FAQ section. */
  faq?: readonly { question: string; answer: string }[];
  /** wa.me digits and email from store settings; null = not listed. */
  whatsappNumber: string | null;
  supportEmail: string | null;
}

/** The homepage's four reasons when the "Kenapa Ammari" section isn't published. */
export const DEFAULT_LLMS_REASONS: readonly LlmsTxtReason[] = [
  { title: "Desain Syar'i", text: "Menutup aurat dan tidak membentuk lekuk tubuh." },
  { title: "Tidak Menerawang", text: "Bahan dipilih agar tidak tembus pandang." },
  { title: "Bahan Premium", text: "Adem dan jatuh dengan rapi." },
  { title: "Nyaman Seharian", text: "Leluasa bergerak dari pagi hingga malam." },
];

/** A sentence or line naming the shipping origin or the payment gateway is dropped whole. The
 * owner's descriptions carry a marketplace-style "Dikirim Dari <kota>" line. */
const FORBIDDEN = /dikirim\s+dari|\bbandung\b|midtrans/i;

export function containsForbiddenText(text: string): boolean {
  return FORBIDDEN.test(text);
}

/** Sanitized HTML → plain-text lines, one per block (paragraph, list item, heading, line break),
 * with every forbidden line removed. */
export function htmlToSafeLines(sanitizedHtml: string): string[] {
  return sanitizedHtml
    .replace(/<br\s*\/?>|<\/(?:p|li|h[1-6]|div|ul|ol|blockquote)>/gi, "\n")
    .split("\n")
    .map((line) => htmlToPlainText(line))
    .filter((line) => line.length > 0 && !containsForbiddenText(line));
}

/** Within one plain-text line, drop just the forbidden sentences. */
function safeText(text: string): string {
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !containsForbiddenText(sentence))
    .join(" ")
    .trim();
}

/** Link text can't contain unescaped brackets in Markdown. */
function linkText(text: string): string {
  return text.replace(/\s+/g, " ").replace(/([[\]\\])/g, "\\$1").trim();
}

function link(text: string, url: string): string {
  return `[${linkText(text)}](${url})`;
}

function sentence(text: string): string {
  const trimmed = text.trim().replace(/[\s;,:]+$/, "");
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function priceText(product: LlmsTxtProduct): string {
  if (product.priceRange && product.priceRange.min !== product.priceRange.max) {
    return `${formatPriceIdr(product.priceRange.min)}–${formatPriceIdr(product.priceRange.max)}`;
  }
  return product.listPrice !== null && product.listPrice > product.price
    ? `${formatPriceIdr(product.price)} (harga normal ${formatPriceIdr(product.listPrice)})`
    : formatPriceIdr(product.price);
}

function productLine(product: LlmsTxtProduct): string {
  const parts = [sentence(priceText(product))];
  if (product.colors.length > 0) {
    parts.push(sentence(`Warna: ${product.colors.map((color) => (color.available ? color.name : `${color.name} (habis)`)).join(", ")}`));
  }
  parts.push(sentence(`Ukuran: ${product.sizes.length > 0 ? product.sizes.join(", ") : "All Size"}`));
  parts.push(product.soldOut ? "Stok: habis (sold out)." : "Stok: tersedia.");
  if (product.highlights.length > 0) parts.push(sentence(`Keunggulan: ${product.highlights.join(", ")}`));
  const notes = product.descriptionHtml ? htmlToSafeLines(product.descriptionHtml).map((line) => line.replace(/[\s.;,:]+$/, "")) : [];
  if (notes.length > 0) parts.push(sentence(`Detail: ${truncateAtWord(notes.join("; "), 400)}`));
  return `- ${link(product.name, product.url)}: ${parts.join(" ")}`;
}

/** A "Terakhir diperbarui: ..." (last-updated) line is page metadata, never a summary. */
const LAST_UPDATED = /^terakhir\s+diperbarui\b/i;

/** The page's first real paragraph as one plain line (skipping a leading "Terakhir diperbarui: …"
 * line), or null when unpublished or nothing safe is left. */
export function infoPageSummary(bodyHtml: string | null): string | null {
  if (!bodyHtml) return null;
  for (const line of htmlToSafeLines(bodyHtml)) {
    if (LAST_UPDATED.test(line)) continue;
    const text = safeText(line);
    if (text) return truncateAtWord(text, 200);
  }
  return null;
}

/** One FAQ entry as plain text, or null when nothing safe is left of it. A question naming the
 * shipping origin or the payment gateway drops the whole entry; in an answer only those lines go. */
function faqEntry(item: { question: string; answer: string }): string[] | null {
  const question = item.question.replace(/\s+/g, " ").trim();
  if (!question || containsForbiddenText(question)) return null;
  const answerLines = item.answer
    .split(/\r?\n/)
    .map((line) => safeText(line.trim()))
    .filter((line) => line.length > 0);
  if (answerLines.length === 0) return null;
  return [`### ${question}`, "", ...answerLines];
}

export function buildLlmsTxt(input: LlmsTxtInput): string {
  const host = new URL(input.origin).host;
  const out: string[] = [
    "# Ammari",
    "",
    `> Ammari adalah brand gamis syar'i dan abaya asal Indonesia. Gamisnya menutup aurat, tidak membentuk lekuk tubuh, tidak menerawang, adem, dan nyaman dipakai seharian, dengan harga terjangkau. Dijual di ${host}, TikTok Shop, dan Shopee.`,
    "",
    "Bahasa situs: Indonesia. Mata uang: Rupiah (IDR). Pengiriman ke seluruh Indonesia.",
    "",
    "## Produk",
    "",
  ];
  if (input.products.length === 0) out.push("Belum ada produk yang ditampilkan.");
  else out.push(...input.products.map(productLine));

  out.push("", "## Keunggulan", "");
  const reasons = input.reasons.length > 0 ? input.reasons : DEFAULT_LLMS_REASONS;
  for (const reason of reasons) {
    const text = safeText(reason.text);
    out.push(`- ${reason.title.trim()}${text ? `: ${sentence(text)}` : ""}`);
  }

  out.push("", "## Cara belanja", "");
  for (const page of input.shoppingPages) {
    const summary = infoPageSummary(page.bodyHtml);
    out.push(`- ${link(page.title, `${input.origin}${page.path}`)}${summary ? `: ${summary}` : ""}`);
  }

  if (input.aboutPage) {
    const summary = infoPageSummary(input.aboutPage.bodyHtml);
    out.push("", "## Tentang Ammari", "", `- ${link(input.aboutPage.title, `${input.origin}${input.aboutPage.path}`)}${summary ? `: ${summary}` : ""}`);
  }

  const blogPosts = (input.blogPosts ?? []).slice(0, LLMS_BLOG_LIMIT);
  if (blogPosts.length > 0) {
    out.push("", "## Blog", "", `Artikel terbaru di ${input.origin}/blog`, "");
    for (const post of blogPosts) {
      // An excerpt naming the shipping origin or the payment gateway is dropped, the link stays.
      const excerpt = post.excerpt.replace(/\s+/g, " ").trim();
      out.push(`- ${link(post.title, post.url)}${excerpt && !containsForbiddenText(excerpt) ? `: ${excerpt}` : ""}`);
    }
  }

  const faqEntries = (input.faq ?? []).map(faqEntry).filter((entry): entry is string[] => entry !== null);
  if (faqEntries.length > 0) {
    out.push("", "## FAQ", "", `Selengkapnya di ${input.origin}/faq`);
    for (const entry of faqEntries) out.push("", ...entry);
  }

  const contact: string[] = [];
  if (input.whatsappNumber) contact.push(`- WhatsApp: ${link(formatWhatsappNumber(input.whatsappNumber), `https://wa.me/${input.whatsappNumber.replace(/\D/g, "")}`)}`);
  if (input.supportEmail) contact.push(`- Email: ${link(input.supportEmail, `mailto:${input.supportEmail}`)}`);
  if (contact.length > 0) out.push("", "## Kontak", "", ...contact);

  out.push("", "## Kebijakan", "", ...input.policyPages.map((page) => `- ${link(page.title, `${input.origin}${page.path}`)}`));

  // Backstop: whatever slipped past the per-field filters, no output line may carry a forbidden term.
  return `${out.filter((line) => !containsForbiddenText(line)).join("\n")}\n`;
}
