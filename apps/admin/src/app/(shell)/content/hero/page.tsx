import { randomUUID } from "node:crypto";
import { PageHeader, Breadcrumb } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { getHomepageSection, listHomepageSections, listPublishableProducts } from "@/lib/content/homepage";
import {
  heroContentSchema,
  heroSlideFromLegacy,
  heroVideoIds,
  legacyHeroContentSchema,
  type ContentImage,
  type HeroSlide,
} from "@/lib/content/homepage-schemas";
import { buildContentImagePreviewUrl } from "@/lib/content/content-image-queries";
import { HOMEPAGE_SECTION_LABELS, sectionHasUnpublishedChanges } from "@/lib/content/homepage-types";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { listVideosByIds } from "@/lib/videos/queries";
import { emptyHeroSlide } from "@/lib/content/hero-slide";
import { HeroForm, type HeroFormValues, type HeroSlideFormValue } from "../_components/hero-form";
import type { ContentImageFieldValue } from "../_components/content-image-field";

function toFieldValue(image: ContentImage): ContentImageFieldValue {
  return {
    storageKey: image.storageKey,
    altText: image.altText,
    width: image.width,
    height: image.height,
    sizes: image.sizes,
    previewUrl: buildContentImagePreviewUrl(image.storageKey),
    mobile:
      image.mobileStorageKey && image.mobileWidth && image.mobileHeight
        ? {
            storageKey: image.mobileStorageKey,
            width: image.mobileWidth,
            height: image.mobileHeight,
            sizes: image.mobileSizes,
            previewUrl: buildContentImagePreviewUrl(image.mobileStorageKey),
          }
        : null,
  };
}

function toSlideFormValue(slide: HeroSlide): HeroSlideFormValue {
  return {
    id: slide.id,
    isActive: slide.isActive,
    mediaKind: slide.media?.kind ?? "none",
    image: slide.media?.kind === "image" ? toFieldValue(slide.media.image) : null,
    videoId: slide.media?.kind === "video" ? slide.media.videoId : null,
    videoAltText: slide.media?.kind === "video" ? slide.media.altText : "",
    eyebrow: slide.eyebrow,
    title: slide.title,
    subtitle: slide.subtitle,
    ctaLabel: slide.ctaLabel,
    ctaTargetType: slide.ctaTarget.type,
    ctaProduct: slide.ctaTarget.type === "product" ? { productId: slide.ctaTarget.productId, fabricColorId: slide.ctaTarget.fabricColorId } : null,
    ctaPath: slide.ctaTarget.type === "path" ? slide.ctaTarget.path : "",
    textTone: slide.textTone,
    textColor: slide.textColor ?? "default",
    textPosition: slide.textPosition,
  };
}

/** The draft as slides: the carousel shape, else a pre-carousel single hero as one slide, else one
 * empty slide (a never-edited hero). */
function draftSlides(draftContent: unknown): HeroSlide[] | null {
  const slides = heroContentSchema.safeParse(draftContent);
  if (slides.success) return slides.data.slides;
  const legacy = legacyHeroContentSchema.safeParse(draftContent);
  if (legacy.success) return [heroSlideFromLegacy(legacy.data, randomUUID())];
  return null;
}

export default async function ContentHeroPage() {
  await requirePermission("content.manage");
  const [section, products, allSections] = await Promise.all([
    getHomepageSection("hero"),
    listPublishableProducts(),
    listHomepageSections(),
  ]);
  const unpublishedSectionLabels = allSections.filter(sectionHasUnpublishedChanges).map((row) => HOMEPAGE_SECTION_LABELS[row.key]);

  const slides = section ? draftSlides(section.draftContent) : null;
  const initialValues: HeroFormValues = {
    isVisible: section?.draftIsVisible ?? true,
    slides: slides ? slides.map(toSlideFormValue) : [emptyHeroSlide(randomUUID())],
  };
  const videos = await listVideosByIds(heroVideoIds(section?.draftContent));

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/content"), { label: "Hero" }]} />
      <PageHeader title="Hero" description="Slide yang pertama dilihat pengunjung di halaman utama, berganti otomatis." />
      <HeroForm initialValues={initialValues} initialVideos={videos} products={products} initialUnpublishedSectionLabels={unpublishedSectionLabels} />
    </>
  );
}
