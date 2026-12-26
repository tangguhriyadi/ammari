import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { isValidBlogSlug } from "@ammari/db/blog-rules";
import { getCachedBlogProductTiles, getLiveBlogIndex, getLiveBlogPost, getLiveBlogRedirect } from "@/lib/content/blog-data";
import { relatedBlogPosts } from "@/lib/content/blog-view";
import { priceTiles } from "@/lib/content/storefront-price";
import { BlogPostView } from "@/components/blog/blog-post-view";

// One live post (docs/plans/blog.md §6.1). A draft, a scheduled post that is not due yet, a deleted
// one and a slug that never existed all answer the SAME 404 (nothing hints a post exists); an old
// slug of a live post answers 308 to the current one. Rendered per request over tag-cached reads.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const post = isValidBlogSlug(slug) ? await getLiveBlogPost(slug) : null;
  if (!post) return {};
  return {
    title: `${post.seoTitle ?? post.title} | Ammari`,
    description: post.seoDescription ?? post.excerpt,
    alternates: { canonical: `/blog/${post.slug}` },
  };
}

export default async function BlogPostPage({ params }: PageProps<"/blog/[slug]">) {
  const { slug } = await params;
  // A string that is not a possible slug never reaches the database.
  if (!isValidBlogSlug(slug)) notFound();

  const post = await getLiveBlogPost(slug);
  if (!post) {
    const current = await getLiveBlogRedirect(slug);
    if (current) permanentRedirect(`/blog/${current}`);
    notFound();
  }

  const [index, cachedTiles] = await Promise.all([
    getLiveBlogIndex(),
    post.productIds.length > 0 ? getCachedBlogProductTiles(post.productIds) : Promise.resolve([]),
  ]);
  return <BlogPostView post={post} tiles={priceTiles(cachedTiles, new Date())} related={relatedBlogPosts(index, post.id)} />;
}
