import type { ContentImageView } from "./homepage-view";
import { buildContentImageSrcSet, buildCoverSizes, buildImageUrl } from "@/lib/storage/public-url";

// The feature block's <picture> (docs/plans/hero-carousel-and-product-video.md Part D). Pure, so
// the exact srcset/sizes are unit-tested. The box is full-bleed (100vw) and 600 px tall at every
// width; `object-cover` fills it, so on a phone a wide desktop image is cut to a narrow middle
// slice and scaled up. An optional phone image ("Foto versi HP", the shared mobile* fields) takes
// over below `md` instead.

/** Tailwind's `md`, where the desktop image takes over. */
export const FEATURE_BLOCK_DESKTOP_MEDIA = "(min-width: 768px)";
export const FEATURE_BLOCK_HEIGHT_PX = 600;

export interface PictureSource {
  media: string;
  srcSet: string;
  sizes: string;
}

export interface PictureImg {
  src: string;
  srcSet: string;
  sizes: string;
  /** The <img>'s own file's intrinsic size (reserves its ratio; the box is fixed anyway). */
  width: number | undefined;
  height: number | undefined;
}

export interface FeatureBlockPicture {
  /** The desktop image for `md` and up; null when there is no phone image (one <img> serves all). */
  source: PictureSource | null;
  img: PictureImg;
}

const aspect = (width: number | null, height: number | null) => (width && height ? width / height : null);

export function buildFeatureBlockPicture(base: string, image: ContentImageView): FeatureBlockPicture {
  const height = { value: FEATURE_BLOCK_HEIGHT_PX, unit: "px" as const };
  const desktop = {
    srcSet: buildContentImageSrcSet(base, image.storageKey, { width: image.width, height: image.height, sizes: image.sizes }),
    sizes: buildCoverSizes(aspect(image.width, image.height), height),
  };
  if (!image.mobileStorageKey) {
    // Unchanged from before Part D: the one image at every width.
    return {
      source: null,
      img: { src: buildImageUrl(base, image.storageKey, 1600), ...desktop, width: image.width ?? undefined, height: image.height ?? undefined },
    };
  }
  return {
    source: { media: FEATURE_BLOCK_DESKTOP_MEDIA, ...desktop },
    img: {
      src: buildImageUrl(base, image.mobileStorageKey, 1600),
      srcSet: buildContentImageSrcSet(base, image.mobileStorageKey, { width: image.mobileWidth, height: image.mobileHeight, sizes: image.mobileSizes }),
      sizes: buildCoverSizes(aspect(image.mobileWidth, image.mobileHeight), height),
      width: image.mobileWidth ?? undefined,
      height: image.mobileHeight ?? undefined,
    },
  };
}
