import Link from "next/link";
import type { StorefrontBlogPostSummary } from "@ammari/db/blog";
import { formatBlogDate } from "@/lib/content/blog-view";
import { BlogCover } from "./blog-cover";

/** The newest post, full width above the grid (page 1 of /blog). Its cover is the page's LCP. */
export function BlogHeroCard({ post }: { post: StorefrontBlogPostSummary }) {
  return (
    <article className="flex flex-col gap-4" data-testid="blog-hero-card">
      <Link href={`/blog/${post.slug}`} aria-hidden="true" tabIndex={-1}>
        <BlogCover cover={post.coverImage} layout="hero" priority />
      </Link>
      <div className="flex max-w-3xl flex-col gap-3">
        <time dateTime={post.publishedAt.toISOString()} className="text-[13px] tracking-[0.12em] text-ink-muted uppercase">
          {formatBlogDate(post.publishedAt)}
        </time>
        <h2 className="font-serif text-[30px] leading-tight font-normal break-words text-ink md:text-[36px]">
          <Link href={`/blog/${post.slug}`} className="hover:underline hover:underline-offset-4">
            {post.title}
          </Link>
        </h2>
        <p className="text-[15px] break-words text-ink-soft">{post.excerpt}</p>
        <Link
          href={`/blog/${post.slug}`}
          aria-label={`Baca selengkapnya: ${post.title}`}
          className="w-fit text-[13px] font-normal tracking-[0.12em] text-ink uppercase underline underline-offset-4"
        >
          Baca selengkapnya
        </Link>
      </div>
    </article>
  );
}
