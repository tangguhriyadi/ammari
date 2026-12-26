import { notFound } from "next/navigation";
import { z } from "zod";
import { Breadcrumb, PageHeader } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { getBlogPostForEdit, listBlogProductOptions } from "@/lib/content/blog";
import { blogBodyImageKeys, blogDisplayStatus } from "@/lib/content/blog-schemas";
import { buildContentImagePreviewUrl } from "@/lib/content/content-image-queries";
import type { ContentImageFieldValue } from "../../_components/content-image-field";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { BlogPostForm } from "../_components/blog-post-form";

export default async function EditBlogPostPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission("content.manage");
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [post, productOptions] = await Promise.all([getBlogPostForEdit(id), listBlogProductOptions()]);
  if (!post) notFound();

  const coverImage = post.coverImage;
  const cover: ContentImageFieldValue | null = coverImage
    ? {
        storageKey: coverImage.storageKey,
        width: coverImage.width,
        height: coverImage.height,
        previewUrl: buildContentImagePreviewUrl(coverImage.storageKey),
        ...(coverImage.sizes ? { sizes: coverImage.sizes } : {}),
        altText: coverImage.altText,
        mobile:
          coverImage.mobileStorageKey && coverImage.mobileWidth && coverImage.mobileHeight
            ? {
                storageKey: coverImage.mobileStorageKey,
                width: coverImage.mobileWidth,
                height: coverImage.mobileHeight,
                previewUrl: buildContentImagePreviewUrl(coverImage.mobileStorageKey),
                ...(coverImage.mobileSizes ? { sizes: coverImage.mobileSizes } : {}),
              }
            : null,
      }
    : null;
  // The body stores keys only (no src): the editor shows each image from these URLs.
  const imagePreviewUrls = Object.fromEntries(blogBodyImageKeys(post.bodyHtml).map((key) => [key, buildContentImagePreviewUrl(key)]));

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/content/blog"), { label: post.title }]} />
      <PageHeader title={post.title} />
      {/* Remounted on every saved revision: the form starts again from what the server saved. */}
      <BlogPostForm
        key={post.revision}
        productOptions={productOptions}
        post={{
          id: post.id,
          revision: post.revision,
          title: post.title,
          slug: post.slug,
          excerpt: post.excerpt,
          bodyHtml: post.bodyHtml,
          seoTitle: post.seoTitle,
          seoDescription: post.seoDescription,
          displayStatus: blogDisplayStatus(post.status, post.publishedAt, new Date()),
          publishedAt: post.publishedAt,
          cover,
          imagePreviewUrls,
          products: post.products,
          slugLocked: post.slugLocked,
        }}
      />
    </>
  );
}
