import type { ReactNode } from "react";
import type { StorefrontBlogPost, StorefrontBlogPostSummary } from "@ammari/db/blog";
import type { PricedProductTile } from "@/lib/content/storefront-price";
import { renderBlogBody } from "@/lib/content/blog-body";
import { formatBlogDate } from "@/lib/content/blog-view";
import { getStorageKeyPrefix, getStoragePublicBaseUrl } from "@/lib/storage/public-url";
import { Container } from "@/components/container";
import { ProductTileGrid } from "@/components/product-tile-grid";
import { BlogCard } from "./blog-card";
import { BlogCover } from "./blog-cover";

// One post's page, shared by /blog/[slug] and the admin's signed preview (/preview/blog/[id]), so
// what the owner checks is what visitors get. Pure presentation: the caller decides which post, its
// priced product tiles and its related posts (docs/plans/blog.md §6.1).
//
// Body typography is by arbitrary variants on the one wrapper, since the body is rendered HTML.
// Nothing assumes a figure holds a single image or that alt text and captions are short: figure is a
// column, images are `h-auto max-w-full` (their width/height attributes reserve the box), captions
// wrap, and long words break instead of widening the page.
const BODY_CLASSES = [
  "text-[17px] leading-[1.75] text-ink-soft [overflow-wrap:anywhere]",
  "[&_p]:my-4 [&_a]:text-brand [&_a]:underline [&_a]:underline-offset-4 [&_strong]:font-bold [&_strong]:text-ink",
  "[&_h2]:mt-10 [&_h2]:mb-3 [&_h2]:font-serif [&_h2]:text-[28px] [&_h2]:leading-tight [&_h2]:font-normal [&_h2]:text-ink",
  "[&_h3]:mt-8 [&_h3]:mb-2 [&_h3]:font-serif [&_h3]:text-[22px] [&_h3]:leading-snug [&_h3]:font-normal [&_h3]:text-ink",
  "[&_ul]:my-4 [&_ul]:list-disc [&_ol]:my-4 [&_ol]:list-decimal [&_li]:ml-6 [&_li]:my-1",
  "[&_figure]:my-8 [&_figure]:flex [&_figure]:flex-col [&_figure]:gap-3",
  "[&_img]:block [&_img]:h-auto [&_img]:w-full [&_img]:max-w-full [&_img]:bg-image-bg",
  "[&_figcaption]:text-[15px] [&_figcaption]:leading-snug [&_figcaption]:text-ink-muted",
].join(" ");

export function BlogPostView({
  post,
  tiles,
  related,
  banner,
}: {
  post: StorefrontBlogPost;
  tiles: PricedProductTile[];
  related: StorefrontBlogPostSummary[];
  /** The preview's "belum tampil di toko" bar. */
  banner?: ReactNode;
}) {
  const bodyHtml = renderBlogBody(post.bodyHtml, {
    storageBaseUrl: getStoragePublicBaseUrl(),
    keyPrefix: getStorageKeyPrefix(),
    onRefusedImage: (key) => console.warn("blog: a body image key is not under this deploy's S3_KEY_PREFIX; the image is not shown", { slug: post.slug, key }),
  });

  return (
    <>
      {banner}
      <article>
        <Container className="pt-6 md:pt-10">
          <BlogCover cover={post.coverImage} layout="post" priority />
          <div className="mx-auto flex max-w-[680px] flex-col gap-4 pt-8 md:pt-10">
            <time dateTime={post.publishedAt.toISOString()} className="text-[13px] tracking-[0.12em] text-ink-muted uppercase">
              {formatBlogDate(post.publishedAt)}
            </time>
            <h1 className="font-serif text-[34px] leading-tight font-normal break-words text-ink md:text-[44px]">{post.title}</h1>
            <div className={BODY_CLASSES} data-testid="blog-post-body" dangerouslySetInnerHTML={{ __html: bodyHtml }} />
          </div>
        </Container>
      </article>

      {tiles.length > 0 && (
        <section aria-labelledby="blog-products-heading" className="py-10 md:py-14" data-testid="blog-products">
          <Container>
            <h2 id="blog-products-heading" className="mb-6 font-serif text-2xl font-normal text-ink">
              Produk di artikel ini
            </h2>
            <ProductTileGrid tiles={tiles} />
          </Container>
        </section>
      )}

      {related.length > 0 && (
        <section aria-labelledby="blog-related-heading" className="border-t border-line py-10 md:py-14" data-testid="blog-related">
          <Container>
            <h2 id="blog-related-heading" className="mb-6 font-serif text-2xl font-normal text-ink">
              Baca juga
            </h2>
            <div className="grid grid-cols-1 gap-x-6 gap-y-10 md:grid-cols-2 lg:grid-cols-3">
              {related.map((item) => (
                <BlogCard key={item.id} post={item} />
              ))}
            </div>
          </Container>
        </section>
      )}
    </>
  );
}
