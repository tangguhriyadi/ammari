import { randomUUID } from "node:crypto";
import { PageHeader, Breadcrumb } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { getHomepageSection, listHomepageSections, listPublishableProducts } from "@/lib/content/homepage";
import { homeVideoContentSchema, homeVideoIds } from "@/lib/content/homepage-schemas";
import { HOMEPAGE_SECTION_LABELS, sectionHasUnpublishedChanges } from "@/lib/content/homepage-types";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { listVideosByIds } from "@/lib/videos/queries";
import { emptyHomeVideoItem, type HomeVideoFormValues } from "@/lib/content/home-video";
import { HomeVideoForm } from "../_components/home-video-form";

/** Konten > Beranda > Video (docs/plans/hero-carousel-and-product-video.md §14). */
export default async function ContentHomeVideoPage() {
  await requirePermission("content.manage");
  const [section, products, allSections] = await Promise.all([getHomepageSection("video"), listPublishableProducts(), listHomepageSections()]);
  const unpublishedSectionLabels = allSections.filter(sectionHasUnpublishedChanges).map((row) => HOMEPAGE_SECTION_LABELS[row.key]);

  const parsed = section ? homeVideoContentSchema.safeParse(section.draftContent) : null;
  const initialValues: HomeVideoFormValues = parsed?.success
    ? {
        isVisible: section!.draftIsVisible,
        title: parsed.data.title,
        subtitle: parsed.data.subtitle,
        videos: parsed.data.videos.map((video) => ({ key: randomUUID(), videoId: video.videoId, description: video.description, linkedProductId: video.linkedProductId })),
      }
    : { isVisible: section?.draftIsVisible ?? true, title: "", subtitle: "", videos: [emptyHomeVideoItem(randomUUID())] };
  const videos = await listVideosByIds(homeVideoIds(section?.draftContent));

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/content"), { label: "Video" }]} />
      <PageHeader title="Video" description="1-3 video pendek di halaman utama, tepat setelah daftar produk." />
      <HomeVideoForm initialValues={initialValues} initialVideos={videos} products={products} initialUnpublishedSectionLabels={unpublishedSectionLabels} />
    </>
  );
}
