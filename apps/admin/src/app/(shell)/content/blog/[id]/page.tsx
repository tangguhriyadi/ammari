import { notFound } from "next/navigation";
import { z } from "zod";
import { Breadcrumb, PageHeader } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { getBlogPostForEdit, listBlogProductOptions } from "@/lib/content/blog";
import { blogDisplayStatus } from "@/lib/content/blog-schemas";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { BlogPostForm } from "../_components/blog-post-form";

export default async function EditBlogPostPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission("content.manage");
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [post, productOptions] = await Promise.all([getBlogPostForEdit(id), listBlogProductOptions()]);
  if (!post) notFound();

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
          hasCover: post.coverImage !== null,
          products: post.products,
          slugLocked: post.slugLocked,
        }}
      />
    </>
  );
}
