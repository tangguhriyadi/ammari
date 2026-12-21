import type { ContentImageView } from "@/lib/content/homepage-view";
import { buildContentImageSrcSet, buildCoverSizes, buildImageSrcSet, buildImageUrl, IMAGE_SIZES } from "@/lib/storage/public-url";

// Media markup for one hero slide (docs/design/storefront.md §5 item 1,
// docs/plans/hero-carousel-and-product-video.md §4). No hooks and no env access: rendered inside
// the client carousel, with the storage base URL resolved by the server and passed down.

/** Tailwind's `md`, where the desktop crop takes over. */
export const HERO_DESKTOP_MEDIA = "(min-width: 768px)";

/** The section's own box: 620px tall below `md`, 85vh from `md`. Used to work out how wide
 * `object-cover` actually renders the photo, for `sizes`. */
const MOBILE_HEIGHT_PX = 620;
const DESKTOP_HEIGHT_VH = 85;

const aspect = (width: number | null, height: number | null) => (width && height ? width / height : null);

/** One `<picture>` (art direction) rather than two images toggled by CSS: the browser fetches only
 * the crop for its viewport, and picks the size from the pre-generated 400/800/1600 set plus
 * 2400/3200 where the upload had the pixels. The box size is fixed by the section, so the photo
 * arriving never shifts layout. `priority` = slide 1, the homepage's LCP element. */
export function HeroPicture({ image, base, priority }: { image: ContentImageView; base: string; priority: boolean }) {
  const desktopAspect = aspect(image.width, image.height);
  const mobileAspect = aspect(image.mobileWidth, image.mobileHeight);
  const desktopSizes = buildCoverSizes(desktopAspect, { value: DESKTOP_HEIGHT_VH, unit: "vh" });
  // Without a mobile crop the one photo serves every viewport, so its `sizes` switches at `md`.
  const fallbackSizes = image.mobileStorageKey
    ? buildCoverSizes(mobileAspect, { value: MOBILE_HEIGHT_PX, unit: "px" })
    : `${HERO_DESKTOP_MEDIA} ${desktopSizes}, ${buildCoverSizes(desktopAspect, { value: MOBILE_HEIGHT_PX, unit: "px" })}`;
  return (
    <picture>
      {image.mobileStorageKey && (
        <source
          media={HERO_DESKTOP_MEDIA}
          srcSet={buildContentImageSrcSet(base, image.storageKey, { width: image.width, height: image.height, sizes: image.sizes })}
          sizes={desktopSizes}
        />
      )}
      <img
        src={buildImageUrl(base, image.mobileStorageKey ?? image.storageKey, 1600)}
        srcSet={
          image.mobileStorageKey
            ? buildContentImageSrcSet(base, image.mobileStorageKey, { width: image.mobileWidth, height: image.mobileHeight, sizes: image.mobileSizes })
            : buildContentImageSrcSet(base, image.storageKey, { width: image.width, height: image.height, sizes: image.sizes })
        }
        sizes={fallbackSizes}
        alt={image.altText}
        fetchPriority={priority ? "high" : "auto"}
        loading={priority ? "eager" : "lazy"}
        decoding={priority ? "sync" : "async"}
        className="absolute inset-0 size-full object-cover"
      />
    </picture>
  );
}

/** A video slide's still (its poster): what shows before the video plays, under reduced motion or
 * Save-Data, and the LCP image when slide 1 is a video. */
export function HeroPosterPicture({
  posterStorageKey,
  posterWidth,
  posterHeight,
  alt,
  base,
  priority,
}: {
  posterStorageKey: string;
  posterWidth: number | null;
  posterHeight: number | null;
  alt: string;
  base: string;
  priority: boolean;
}) {
  const posterAspect = aspect(posterWidth, posterHeight);
  const sizes = `${HERO_DESKTOP_MEDIA} ${buildCoverSizes(posterAspect, { value: DESKTOP_HEIGHT_VH, unit: "vh" })}, ${buildCoverSizes(posterAspect, { value: MOBILE_HEIGHT_PX, unit: "px" })}`;
  return (
    // A plain <img> with our own srcset, like every storefront image: next/image cannot emit one
    // with images.unoptimized (docs/plans/pdp-gallery.md §5).
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={buildImageUrl(base, posterStorageKey, 1600)}
      srcSet={buildImageSrcSet(base, posterStorageKey, IMAGE_SIZES)}
      sizes={sizes}
      alt={alt}
      fetchPriority={priority ? "high" : "auto"}
      loading={priority ? "eager" : "lazy"}
      className="absolute inset-0 size-full object-cover"
    />
  );
}
