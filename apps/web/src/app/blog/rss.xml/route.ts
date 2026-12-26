import { getLiveBlogIndex } from "@/lib/content/blog-data";
import { BLOG_LISTING_DESCRIPTION, BLOG_LISTING_TITLE } from "@/lib/content/blog-metadata";
import { buildBlogRss } from "@/lib/seo/rss";
import { siteOrigin } from "@/lib/site-origin";

// The blog's RSS feed. Rendered per request over the same tag-cached, time-filtered index as the
// listing, so a publish shows on the next request and a draft, a scheduled or a deleted post never
// does. No live post is a 404 (like /blog itself), not an empty feed; a failed read is a 500.
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const posts = await getLiveBlogIndex();
  if (posts.length === 0) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(buildBlogRss(siteOrigin(), BLOG_LISTING_TITLE, BLOG_LISTING_DESCRIPTION, posts), {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
