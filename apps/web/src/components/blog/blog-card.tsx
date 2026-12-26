import Link from "next/link";
import type { StorefrontBlogPostSummary } from "@ammari/db/blog";
import { formatBlogDate } from "@/lib/content/blog-view";
import { BlogCover } from "./blog-cover";

/** One post in the listing grid and "Baca juga": a 4:3 cover, the date, the title in sentence case
 * (Cormorant, owner answer 8) and the excerpt clamped to 3 lines. The whole card is one link. */
export function BlogCard({ post }: { post: StorefrontBlogPostSummary }) {
  return (
    <article className="group/card min-w-0" data-testid="blog-card">
      <Link href={`/blog/${post.slug}`} className="flex flex-col gap-3">
        <BlogCover cover={post.coverImage} layout="card" />
        <time dateTime={post.publishedAt.toISOString()} className="text-[13px] tracking-[0.12em] text-ink-muted uppercase">
          {formatBlogDate(post.publishedAt)}
        </time>
        <h3 className="font-serif text-[22px] leading-snug font-normal break-words text-ink group-hover/card:underline group-hover/card:underline-offset-4">{post.title}</h3>
        <p className="line-clamp-3 text-[15px] break-words text-ink-soft">{post.excerpt}</p>
      </Link>
    </article>
  );
}
