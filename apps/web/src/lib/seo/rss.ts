import { containsForbiddenText } from "./llms-txt";

// /blog/rss.xml (docs/plans/blog.md §7.3): RSS 2.0 with an atom:link rel=self. Pure: the route reads
// the live posts, this only formats them, so escaping and dates are unit-tested without a DB.

export const RSS_ITEM_LIMIT = 20;

export interface RssPost {
  slug: string;
  title: string;
  excerpt: string;
  publishedAt: Date;
  contentUpdatedAt: Date;
}

/** Escapes the five XML specials and drops characters XML 1.0 forbids (a stray control code from
 * pasted text would make the whole feed unparseable). */
export function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** RFC 822 in UTC ("Fri, 25 Dec 2026 10:00:00 GMT"), which `toUTCString` already is. */
export function rfc822(date: Date): string {
  return date.toUTCString();
}

/** `posts` are the LIVE posts, newest first. */
export function buildBlogRss(origin: string, title: string, description: string, posts: readonly RssPost[]): string {
  const latest = posts.slice(0, RSS_ITEM_LIMIT);
  const lastBuild = latest.reduce((max, post) => Math.max(max, post.publishedAt.getTime(), post.contentUpdatedAt.getTime()), 0);
  const items = latest.map((post) => {
    const url = `${origin}/blog/${encodeURIComponent(post.slug)}`;
    // An excerpt naming the shipping origin or the payment gateway is left out, the item stays.
    const excerpt = post.excerpt.replace(/\s+/g, " ").trim();
    return [
      "    <item>",
      `      <title>${escapeXml(post.title)}</title>`,
      `      <link>${escapeXml(url)}</link>`,
      `      <guid isPermaLink="true">${escapeXml(url)}</guid>`,
      `      <pubDate>${rfc822(post.publishedAt)}</pubDate>`,
      ...(excerpt && !containsForbiddenText(excerpt) ? [`      <description>${escapeXml(excerpt)}</description>`] : []),
      "    </item>",
    ].join("\n");
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(title)}</title>`,
    `    <link>${escapeXml(`${origin}/blog`)}</link>`,
    `    <description>${escapeXml(description)}</description>`,
    "    <language>id-ID</language>",
    `    <lastBuildDate>${rfc822(new Date(lastBuild))}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(`${origin}/blog/rss.xml`)}" rel="self" type="application/rss+xml" />`,
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
