import { blogPageTitle } from "@ammari/db/blog-rules";
import {
  GOOGLE_PREVIEW_DESCRIPTION_LENGTH,
  GOOGLE_PREVIEW_TITLE_LENGTH,
  truncateForPreview,
} from "@/lib/content/blog-schemas";

/** How the post may look as a Google result (docs/plans/blog.md §5.2), from the effective values:
 * the SEO title else the title, the SEO description else the excerpt. The title is the FINAL one
 * the storefront prints: a trailing "| Ammari" typed into the SEO title is dropped and the site's own
 * " | Ammari" appended once (blogPageTitle, the same function the storefront uses). An approximation:
 * Google cuts by pixel width, not characters. */
export function GooglePreview({ title, seoTitle, slug, description }: { title: string; seoTitle: string; slug: string; description: string }) {
  const shownTitle = truncateForPreview(blogPageTitle(seoTitle, title.trim() || "Judul artikel"), GOOGLE_PREVIEW_TITLE_LENGTH);
  const shownDescription = description.trim()
    ? truncateForPreview(description, GOOGLE_PREVIEW_DESCRIPTION_LENGTH)
    : "Ringkasan atau deskripsi SEO akan tampil di sini.";
  return (
    <div className="flex flex-col gap-0.5 rounded-md border border-neutral-200 bg-white p-3" data-testid="google-preview" role="group" aria-label="Pratinjau hasil Google">
      <span className="truncate text-sm text-neutral-600">ammari.id › blog › {slug || "slug-artikel"}</span>
      <span className="text-lg leading-snug text-[#1a0dab]">{shownTitle}</span>
      <span className="text-sm text-neutral-700">{shownDescription}</span>
    </div>
  );
}
