import "server-only";
import type { Metadata } from "next";
import { blogDisplayTitle, blogPageTitle } from "@ammari/db/blog-rules";
import type { StorefrontBlogPost, StorefrontBlogPostSummary } from "@ammari/db/blog";
import { getStorageKeyPrefix, getStoragePublicBaseUrl } from "@/lib/storage/public-url";
import { SITE_NAME } from "@/lib/seo/json-ld";
import { getSiteOgImage } from "./site-og-image";
import { resolveBlogOgImage, type BlogOgImage } from "./blog-og";

// Metadata for the two blog routes (docs/plans/blog.md §7.1). The page <title> is built here with
// the site's " | Ammari" appended exactly once (a SEO title typed with its own suffix is stripped
// first, see blogPageTitle).

export const BLOG_LISTING_TITLE = "Catatan Ammari";
export const BLOG_LISTING_DESCRIPTION = "Tips memilih gamis syar'i dan abaya yang nyaman: panduan bahan, ukuran, busui dan wudhu friendly dari Ammari.";
export const BLOG_RSS_PATH = "/blog/rss.xml";

/** The same feed link on /blog and every post. Relative: resolved against the layout's metadataBase. */
const RSS_ALTERNATE = { "application/rss+xml": [{ url: BLOG_RSS_PATH, title: BLOG_LISTING_TITLE }] };

/** The image a post or the listing shares: its generated JPEG, else its cover, else the site image. */
export async function blogOgImageFor(post: Pick<StorefrontBlogPostSummary, "ogImageKey" | "coverImage">): Promise<BlogOgImage> {
  const site = await getSiteOgImage();
  return resolveBlogOgImage(post, getStoragePublicBaseUrl(), getStorageKeyPrefix(), { ...site, type: "image/jpeg" });
}

function ogImages(image: BlogOgImage) {
  return [{ url: image.url, width: image.width, height: image.height, alt: image.alt, type: image.type }];
}

export function blogPostMetadata(post: StorefrontBlogPost, image: BlogOgImage): Metadata {
  const canonical = `/blog/${post.slug}`;
  const description = post.seoDescription ?? post.excerpt;
  const modified = post.contentUpdatedAt.getTime() > post.publishedAt.getTime() ? post.contentUpdatedAt : post.publishedAt;
  return {
    title: blogPageTitle(post.seoTitle, post.title),
    description,
    alternates: { canonical, types: RSS_ALTERNATE },
    openGraph: {
      type: "article",
      siteName: SITE_NAME,
      locale: "id_ID",
      url: canonical,
      title: blogDisplayTitle(post.seoTitle, post.title),
      description,
      publishedTime: post.publishedAt.toISOString(),
      modifiedTime: modified.toISOString(),
      images: ogImages(image),
    },
    twitter: { card: "summary_large_image" },
  };
}

export function blogListingMetadata(page: number, image: BlogOgImage): Metadata {
  const canonical = page > 1 ? `/blog?page=${page}` : "/blog";
  return {
    title: `${BLOG_LISTING_TITLE} | ${SITE_NAME}`,
    description: BLOG_LISTING_DESCRIPTION,
    alternates: { canonical, types: RSS_ALTERNATE },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      locale: "id_ID",
      url: canonical,
      title: BLOG_LISTING_TITLE,
      description: BLOG_LISTING_DESCRIPTION,
      images: ogImages(image),
    },
    twitter: { card: "summary_large_image" },
  };
}
