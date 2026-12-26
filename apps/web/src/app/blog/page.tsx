import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLiveBlogIndex } from "@/lib/content/blog-data";
import { paginateBlogPosts, parseBlogPage } from "@/lib/content/blog-view";
import { blogListingMetadata, blogOgImageFor, BLOG_LISTING_DESCRIPTION } from "@/lib/content/blog-metadata";
import { buildBlogJsonLd, buildBreadcrumbJsonLd, BLOG_BREADCRUMB_NAME, HOME_BREADCRUMB_NAME } from "@/lib/seo/json-ld";
import { siteOrigin } from "@/lib/site-origin";
import { JsonLd } from "@/components/json-ld";
import { Container } from "@/components/container";
import { Eyebrow } from "@/components/eyebrow";
import { BlogCard } from "@/components/blog/blog-card";
import { BlogHeroCard } from "@/components/blog/blog-hero-card";

// "Catatan Ammari" (docs/plans/blog.md §6.1). Rendered per request over the tag-cached post index:
// a post scheduled for later appears on the first request after its time with no job or deploy.
// No live post, or a page past the last one, is a 404 (owner answer 4); "Muat lebih banyak" is a
// plain crawlable link to ?page=N.
export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: PageProps<"/blog">): Promise<Metadata> {
  const page = parseBlogPage((await searchParams).page);
  // The newest live post's image (its generated JPEG, else its cover), else the site image.
  const newest = (await getLiveBlogIndex())[0] ?? { ogImageKey: null, coverImage: null };
  return blogListingMetadata(page ?? 1, await blogOgImageFor(newest));
}

export default async function BlogListingPage({ searchParams }: PageProps<"/blog">) {
  const page = parseBlogPage((await searchParams).page);
  if (page === null) notFound();
  const listing = paginateBlogPosts(await getLiveBlogIndex(), page);
  if (!listing) notFound();

  const origin = siteOrigin();
  const blogJsonLd = buildBlogJsonLd({
    origin,
    description: BLOG_LISTING_DESCRIPTION,
    posts: [...(listing.hero ? [listing.hero] : []), ...listing.cards].map((post) => ({ slug: post.slug, title: post.title, datePublished: post.publishedAt })),
  });
  const breadcrumbJsonLd = buildBreadcrumbJsonLd([
    { name: HOME_BREADCRUMB_NAME, url: `${origin}/` },
    { name: BLOG_BREADCRUMB_NAME, url: `${origin}/blog` },
  ]);

  return (
    <Container className="py-10 md:py-14">
      <JsonLd data={blogJsonLd} />
      <JsonLd data={breadcrumbJsonLd} />
      <header className="mb-8 flex flex-col gap-2">
        <Eyebrow>Blog</Eyebrow>
        <h1 className="font-serif text-[30px] leading-tight font-normal text-ink">Catatan Ammari</h1>
      </header>

      {listing.hero && <BlogHeroCard post={listing.hero} />}

      {listing.cards.length > 0 && (
        <section aria-label="Artikel" className={listing.hero ? "mt-12 md:mt-16" : undefined}>
          {!listing.hero && <h2 className="sr-only">Artikel</h2>}
          <div className="grid grid-cols-1 gap-x-6 gap-y-10 md:grid-cols-2 lg:grid-cols-3" data-testid="blog-grid">
            {listing.cards.map((post) => (
              <BlogCard key={post.id} post={post} />
            ))}
          </div>
        </section>
      )}

      {(listing.nextPage !== null || listing.page > 1) && (
        <nav aria-label="Halaman artikel" className="mt-12 flex flex-wrap items-center justify-center gap-6">
          {listing.page > 1 && (
            <Link
              href={listing.page === 2 ? "/blog" : `/blog?page=${listing.page - 1}`}
              className="text-[13px] font-normal tracking-[0.12em] text-ink uppercase underline underline-offset-4"
            >
              Sebelumnya
            </Link>
          )}
          {listing.nextPage !== null && (
            <Link
              href={`/blog?page=${listing.nextPage}`}
              className="inline-flex min-h-[52px] items-center justify-center border border-ink px-6 text-[13px] font-normal tracking-[0.12em] text-ink uppercase hover:bg-surface"
            >
              Muat lebih banyak
            </Link>
          )}
        </nav>
      )}
    </Container>
  );
}
