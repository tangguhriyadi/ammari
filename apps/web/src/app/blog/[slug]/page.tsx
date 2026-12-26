import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { isValidBlogSlug } from "@ammari/db/blog-rules";
import { getCachedBlogProductTiles, getLiveBlogIndex, getLiveBlogPost, getLiveBlogRedirect } from "@/lib/content/blog-data";
import { relatedBlogPosts } from "@/lib/content/blog-view";
import { blogOgImageFor, blogPostMetadata } from "@/lib/content/blog-metadata";
import { buildBlogPostingJsonLd, buildBreadcrumbJsonLd, BLOG_BREADCRUMB_NAME, HOME_BREADCRUMB_NAME } from "@/lib/seo/json-ld";
import { siteOrigin } from "@/lib/site-origin";
import { JsonLd } from "@/components/json-ld";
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
  return blogPostMetadata(post, await blogOgImageFor(post));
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

  const [index, cachedTiles, ogImage] = await Promise.all([
    getLiveBlogIndex(),
    post.productIds.length > 0 ? getCachedBlogProductTiles(post.productIds) : Promise.resolve([]),
    blogOgImageFor(post),
  ]);
  const origin = siteOrigin();
  const postingJsonLd = buildBlogPostingJsonLd({
    origin,
    slug: post.slug,
    headline: post.title,
    description: post.seoDescription ?? post.excerpt,
    image: ogImage.url,
    datePublished: post.publishedAt,
    dateModified: post.contentUpdatedAt.getTime() > post.publishedAt.getTime() ? post.contentUpdatedAt : post.publishedAt,
  });
  const breadcrumbJsonLd = buildBreadcrumbJsonLd([
    { name: HOME_BREADCRUMB_NAME, url: `${origin}/` },
    { name: BLOG_BREADCRUMB_NAME, url: `${origin}/blog` },
    { name: post.title, url: `${origin}/blog/${post.slug}` },
  ]);
  return (
    <>
      <JsonLd data={postingJsonLd} />
      <JsonLd data={breadcrumbJsonLd} />
      <BlogPostView post={post} tiles={priceTiles(cachedTiles, new Date())} related={relatedBlogPosts(index, post.id)} />
    </>
  );
}
