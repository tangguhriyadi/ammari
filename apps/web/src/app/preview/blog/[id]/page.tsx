import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getBlogPostForPreview } from "@ammari/db/blog";
import { getStorefrontProductTiles } from "@ammari/db/storefront";
import { getLiveBlogIndex } from "@/lib/content/blog-data";
import { relatedBlogPosts } from "@/lib/content/blog-view";
import { priceTiles } from "@/lib/content/storefront-price";
import { verifyBlogPreviewToken } from "@/lib/preview/token";
import { BlogPostView } from "@/components/blog/blog-post-view";

// The admin's "Pratinjau" for a blog post (docs/plans/blog.md §7.4): the SAME post component the
// public page uses, for any status (draft, scheduled or published), never cached, behind a signed
// 15-minute token bound to this post id. A missing, malformed, expired, tampered or other-post token,
// an id that is not a UUID, a deleted post and an unknown post are ALL the same 404, so a bad guess
// learns nothing. next.config.ts's headers() also sets no-store and X-Robots-Tag for this path.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Pratinjau | Ammari",
  robots: { index: false, follow: false },
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PreviewBlogPostPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const [{ id }, { token }] = await Promise.all([params, searchParams]);
  if (!UUID_PATTERN.test(id) || !token || !verifyBlogPreviewToken(token, id.toLowerCase())) notFound();

  const post = await getBlogPostForPreview(id.toLowerCase());
  if (!post) notFound();

  // Uncached on purpose: the preview shows the product tiles as they are now.
  const [index, tiles] = await Promise.all([
    getLiveBlogIndex(),
    getStorefrontProductTiles(post.productIds.map((productId) => ({ productId, fabricColorId: null }))),
  ]);
  return (
    <BlogPostView
      post={post}
      tiles={priceTiles(tiles, new Date())}
      related={relatedBlogPosts(index, post.id)}
      banner={
        <p className="bg-warning-50 px-4 py-2 text-center text-[15px] text-warning-700" data-testid="blog-preview-banner">
          Pratinjau — belum tampil di toko. Tautan ini kedaluwarsa dalam beberapa menit.
        </p>
      }
    />
  );
}
