import type { HomepageSectionContent } from "@ammari/db/storefront";
import type { WhyAmmariIconKey } from "@ammari/db/why-ammari";
import { HOME_VIDEO_MAX_VIDEOS } from "@ammari/db/storefront-settings";

// Pure data-mapping from the homepage CMS's raw JSONB `HomepageSectionContent[]` (published OR
// draft — both shapes are identical, see @ammari/db/storefront) into a render-ready view model.
// Every field is read DEFENSIVELY (duck-typed, no trusting the shape) — same posture
// apps/web/src/app/preview/home/structural-sections.tsx already takes, and for the same reason:
// apps/web has no access to apps/admin's own Zod schemas across the monorepo boundary (see that
// file's own doc comment), so this is the one place a malformed/partial section's content gets
// turned into "skip this section" instead of a crash. A hidden section (`isVisible: false`) or
// one that was simply never published (`content: null`) is treated identically: no view, not
// rendered — the "hidden/empty sections not rendered" rule from docs/design/storefront.md §5.

export interface HomepageProductRefView {
  productId: string;
  fabricColorId: string | null;
}

export interface ContentImageView {
  storageKey: string;
  altText: string;
  mobileStorageKey: string | null;
  /** Original dimensions, for aspect-ratio-correct `sizes`. Null on malformed/legacy JSON. */
  width: number | null;
  height: number | null;
  mobileWidth: number | null;
  mobileHeight: number | null;
  /** Widths that exist in storage; null = uploaded before retina variants (base sizes only). */
  sizes: number[] | null;
  mobileSizes: number[] | null;
}

export type HeroCtaTargetView = { type: "anchor" } | { type: "product"; ref: HomepageProductRefView } | { type: "path"; path: string };

/** One carousel slide (docs/plans/hero-carousel-and-product-video.md §2.1). */
export interface HeroSlideView {
  id: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  /** Empty = no button. */
  ctaLabel: string;
  ctaTarget: HeroCtaTargetView;
  /** Null for a video slide or a text-only slide. */
  image: ContentImageView | null;
  /** A video slide: rendered only once the video is ready (resolved in homepage-resolve.ts). */
  video: { videoId: string; altText: string } | null;
  textTone: "light" | "dark";
  /** Eyebrow and headline colour only; absent/unknown = "default". */
  textColor: "default" | "black" | "white";
  textPosition: "left" | "center" | "right";
}

export interface HeroView {
  /** Active slides only, in order. Never empty. */
  slides: HeroSlideView[];
}

export interface ProductGridView {
  title: string;
  tiles: HomepageProductRefView[];
}

export interface FeatureBlockView {
  title: string;
  subtitle: string;
  ctaLabel: string;
  linkedProduct: HomepageProductRefView;
  image: ContentImageView | null;
}

export interface WhyAmmariPointView {
  icon: WhyAmmariIconKey;
  title: string;
  text: string;
}

export interface WhyAmmariView {
  eyebrow: string;
  heading: string;
  points: WhyAmmariPointView[];
}

/** One clip of the homepage "Video" section (docs/plans/hero-carousel-and-product-video.md §14). */
export interface HomeVideoItemView {
  videoId: string;
  /** Accessible name and VideoObject name/description. Never empty (a clip without one is skipped). */
  description: string;
  /** Wraps the clip in a link to this product page (resolved in homepage-resolve.ts). */
  linkedProduct: HomepageProductRefView | null;
}

export interface HomeVideoView {
  title: string;
  subtitle: string;
  /** 1-3 clips, in the admin's order. */
  videos: HomeVideoItemView[];
}

export interface HomepageView {
  hero: HeroView | null;
  productGrid: ProductGridView | null;
  homeVideo: HomeVideoView | null;
  featureBlock: FeatureBlockView | null;
  whyAmmari: WhyAmmariView | null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

const WHY_AMMARI_ICON_KEY_SET = new Set<string>([
  "syari_design",
  "premium_fabric",
  "careful_tailoring",
  "all_day_comfort",
  "easy_care",
  "not_see_through",
  "nursing_friendly",
  "responsive_service",
]);

function readProductRef(value: unknown): HomepageProductRefView | null {
  const row = record(value);
  if (typeof row.productId !== "string" || row.productId.length === 0) return null;
  const fabricColorId = typeof row.fabricColorId === "string" ? row.fabricColorId : null;
  return { productId: row.productId, fabricColorId };
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function sizeList(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const sizes = value.filter((item): item is number => positiveInt(item) !== null);
  return sizes.length > 0 ? sizes : null;
}

function readContentImage(value: unknown): ContentImageView | null {
  const row = record(value);
  if (typeof row.storageKey !== "string" || row.storageKey.length === 0) return null;
  return {
    storageKey: row.storageKey,
    altText: text(row.altText),
    mobileStorageKey: typeof row.mobileStorageKey === "string" ? row.mobileStorageKey : null,
    width: positiveInt(row.width),
    height: positiveInt(row.height),
    mobileWidth: positiveInt(row.mobileWidth),
    mobileHeight: positiveInt(row.mobileHeight),
    sizes: sizeList(row.sizes),
    mobileSizes: sizeList(row.mobileSizes),
  };
}

/** Internal path for a slide button: same-site only (mirrors the admin's save-time rule, re-checked
 * because this JSON is untrusted here). */
export function isSafeInternalPath(path: string): boolean {
  return path.length <= 200 && /^\/(?![\/\\])[A-Za-z0-9\-._~!$&'()*+,;=:@%/?#]*$/.test(path);
}

function readCtaTarget(value: unknown): HeroCtaTargetView {
  const targetRow = record(value);
  if (targetRow.type === "product") {
    const ref = readProductRef(targetRow);
    if (ref) return { type: "product", ref };
  }
  if (targetRow.type === "path" && typeof targetRow.path === "string" && isSafeInternalPath(targetRow.path)) {
    return { type: "path", path: targetRow.path };
  }
  return { type: "anchor" };
}

function readSlide(value: unknown, index: number): HeroSlideView | null {
  const row = record(value);
  if (row.isActive !== true) return null;
  const title = text(row.title);
  const media = record(row.media);
  const image = media.kind === "image" ? readContentImage(media.image) : null;
  const video =
    media.kind === "video" && typeof media.videoId === "string" && media.videoId.length > 0 ? { videoId: media.videoId, altText: text(media.altText) } : null;
  const eyebrow = text(row.eyebrow);
  const subtitle = text(row.subtitle);
  const ctaLabel = text(row.ctaLabel);
  // Slides after the first may have no text at all, but a slide with nothing to show (no media, no
  // text, no button) is skipped rather than rendered as an empty box.
  if (!title && !eyebrow && !subtitle && !ctaLabel && !image && !video) return null;
  return {
    id: typeof row.id === "string" && row.id.length > 0 ? row.id : `slide-${index}`,
    eyebrow,
    title,
    subtitle,
    ctaLabel,
    ctaTarget: readCtaTarget(row.ctaTarget),
    image,
    video,
    textTone: row.textTone === "light" ? "light" : "dark",
    textColor: row.textColor === "black" || row.textColor === "white" ? row.textColor : "default",
    textPosition: row.textPosition === "center" || row.textPosition === "right" ? row.textPosition : "left",
  };
}

function buildHero(content: unknown): HeroView | null {
  const row = record(content);
  if (Array.isArray(row.slides)) {
    const slides = row.slides
      .slice(0, 6)
      .map(readSlide)
      .filter((slide): slide is HeroSlideView => slide !== null);
    return slides.length > 0 ? { slides } : null;
  }

  // A hero saved before the carousel (or the previous release's shape): one slide, as it looked.
  const headline = text(row.headline);
  if (headline.length === 0) return null; // no real content to show — treat as empty, skip
  return {
    slides: [
      {
        id: "legacy",
        eyebrow: text(row.eyebrow),
        title: headline,
        subtitle: "",
        ctaLabel: text(row.ctaLabel),
        ctaTarget: readCtaTarget(row.ctaTarget),
        image: readContentImage(row.image),
        video: null,
        textTone: "dark",
        textColor: "default",
        textPosition: "left",
      },
    ],
  };
}

function buildProductGrid(content: unknown): ProductGridView | null {
  const row = record(content);
  const tiles = Array.isArray(row.tiles) ? row.tiles.map(readProductRef).filter((ref): ref is HomepageProductRefView => ref !== null) : [];
  if (tiles.length === 0) return null; // nothing to show

  return { title: text(row.title), tiles };
}

function buildHomeVideo(content: unknown): HomeVideoView | null {
  const row = record(content);
  const rawVideos = Array.isArray(row.videos) ? row.videos : [];
  const seen = new Set<string>();
  const videos: HomeVideoItemView[] = [];
  for (const rawVideo of rawVideos) {
    const videoRow = record(rawVideo);
    const description = text(videoRow.description).trim();
    if (typeof videoRow.videoId !== "string" || videoRow.videoId.length === 0 || seen.has(videoRow.videoId) || !description) continue;
    seen.add(videoRow.videoId);
    const linkedProduct =
      typeof videoRow.linkedProductId === "string" && videoRow.linkedProductId.length > 0 ? { productId: videoRow.linkedProductId, fabricColorId: null } : null;
    videos.push({ videoId: videoRow.videoId, description, linkedProduct });
  }
  if (videos.length === 0) return null;
  return { title: text(row.title).trim(), subtitle: text(row.subtitle).trim(), videos: videos.slice(0, HOME_VIDEO_MAX_VIDEOS) };
}

function buildFeatureBlock(content: unknown): FeatureBlockView | null {
  const row = record(content);
  const linkedProduct = readProductRef(row.linkedProduct);
  if (!linkedProduct) return null; // no product to link to — nothing to show

  return {
    title: text(row.title),
    subtitle: text(row.subtitle),
    ctaLabel: text(row.ctaLabel),
    linkedProduct,
    image: readContentImage(row.image),
  };
}

function buildWhyAmmari(content: unknown): WhyAmmariView | null {
  const row = record(content);
  const rawPoints = Array.isArray(row.points) ? row.points : [];
  const points: WhyAmmariPointView[] = [];
  for (const rawPoint of rawPoints) {
    const pointRow = record(rawPoint);
    const title = text(pointRow.title);
    if (title.length === 0) continue;
    const icon = typeof pointRow.icon === "string" && WHY_AMMARI_ICON_KEY_SET.has(pointRow.icon) ? (pointRow.icon as WhyAmmariIconKey) : null;
    if (!icon) continue; // an unrecognized icon key — skip this one point rather than crash
    points.push({ icon, title, text: text(pointRow.text) });
  }
  if (points.length === 0) return null;

  return { eyebrow: text(row.eyebrow), heading: text(row.heading), points: points.slice(0, 4) };
}

/** `sections` is either the published read (`getPublishedHomepageContent`) or the draft read
 * (`getDraftHomepageContent`, used by `/preview/home`) — identical shape either way, so this one
 * function backs both. A section with `isVisible: false`, or whose content doesn't parse into
 * anything meaningful, comes back `null` and the caller simply doesn't render it. */
export function buildHomepageView(sections: HomepageSectionContent[]): HomepageView {
  const byKey = new Map(sections.map((section) => [section.key, section]));

  const hero = byKey.get("hero");
  const productGrid = byKey.get("product_grid");
  const featureBlock = byKey.get("feature_block");
  const whyAmmari = byKey.get("why_ammari");
  const homeVideo = byKey.get("video");

  return {
    hero: hero?.isVisible ? buildHero(hero.content) : null,
    productGrid: productGrid?.isVisible ? buildProductGrid(productGrid.content) : null,
    homeVideo: homeVideo?.isVisible ? buildHomeVideo(homeVideo.content) : null,
    featureBlock: featureBlock?.isVisible ? buildFeatureBlock(featureBlock.content) : null,
    whyAmmari: whyAmmari?.isVisible ? buildWhyAmmari(whyAmmari.content) : null,
  };
}
