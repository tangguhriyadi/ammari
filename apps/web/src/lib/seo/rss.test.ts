import { describe, expect, test } from "vitest";
import { buildBlogRss, escapeXml, RSS_ITEM_LIMIT, type RssPost } from "./rss";

const ORIGIN = "https://ammari.id";

function post(n: number, overrides: Partial<RssPost> = {}): RssPost {
  return {
    slug: `artikel-${n}`,
    title: `Artikel ${n}`,
    excerpt: `Ringkasan ${n}`,
    publishedAt: new Date(Date.UTC(2026, 11, 25, 10, 0, 0) - n * 3_600_000),
    contentUpdatedAt: new Date(Date.UTC(2026, 11, 25, 10, 0, 0) - n * 3_600_000),
    ...overrides,
  };
}

describe("buildBlogRss", () => {
  test("RSS 2.0 with a self link, absolute permalinks and RFC 822 UTC dates", () => {
    const xml = buildBlogRss(ORIGIN, "Catatan Ammari", "Deskripsi", [post(1)]);
    expect(xml).toContain('<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">');
    expect(xml).toContain('<atom:link href="https://ammari.id/blog/rss.xml" rel="self" type="application/rss+xml" />');
    expect(xml).toContain("<link>https://ammari.id/blog/artikel-1</link>");
    expect(xml).toContain('<guid isPermaLink="true">https://ammari.id/blog/artikel-1</guid>');
    expect(xml).toContain("<pubDate>Fri, 25 Dec 2026 09:00:00 GMT</pubDate>");
    expect(xml).toContain("<description>Ringkasan 1</description>");
  });

  test("escapes XML specials and drops control characters", () => {
    const xml = buildBlogRss(ORIGIN, "A & B", "x", [post(1, { title: `<b>"Gamis" & 'abaya'</b>`, excerpt: "a\u0001b <c>" })]);
    expect(xml).toContain("<title>&lt;b&gt;&quot;Gamis&quot; &amp; &apos;abaya&apos;&lt;/b&gt;</title>");
    expect(xml).toContain("<description>ab &lt;c&gt;</description>");
    expect(xml).toContain("<title>A &amp; B</title>");
    expect(escapeXml("\u0000\u0008ok")).toBe("ok");
  });

  test("lists only the newest RSS_ITEM_LIMIT posts, in the order given", () => {
    const posts = Array.from({ length: RSS_ITEM_LIMIT + 5 }, (_, i) => post(i + 1));
    const xml = buildBlogRss(ORIGIN, "t", "d", posts);
    expect(xml.match(/<item>/g)).toHaveLength(RSS_ITEM_LIMIT);
    expect(xml).toContain("artikel-1<");
    expect(xml).not.toContain(`artikel-${RSS_ITEM_LIMIT + 1}<`);
  });

  test("an excerpt naming the origin city or the gateway is left out, the item stays", () => {
    const xml = buildBlogRss(ORIGIN, "t", "d", [post(1, { excerpt: "Dikirim dari Bandung" })]);
    expect(xml).toContain("<title>Artikel 1</title>");
    expect(xml).not.toContain("<description>Dikirim");
  });
});
