import { Breadcrumb, PageHeader } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { BlogPostForm } from "../_components/blog-post-form";

/** Never saved: only the text fields are live until the first "Simpan draf" creates the row
 * (photos and products are keyed by the post id, docs/plans/blog.md §5.2). */
export default async function NewBlogPostPage() {
  await requirePermission("content.manage");
  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/content/blog"), { label: "Tulis artikel" }]} />
      <PageHeader title="Tulis Artikel" />
      <BlogPostForm productOptions={[]} />
    </>
  );
}
