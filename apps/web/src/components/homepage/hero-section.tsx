import type { ResolvedHero } from "@/lib/content/homepage-resolve";
import { buildContentImageSrcSet, buildCoverSizes, getStoragePublicBaseUrl, storageImageUrl } from "@/lib/storage/public-url";
import { Eyebrow } from "@/components/eyebrow";
import { HeroCtaLink } from "@/components/buttons";

/** Tailwind's `md`, where the desktop crop takes over. */
const DESKTOP_MEDIA = "(min-width: 768px)";

/** The section's own box: 620px tall below `md`, 85vh from `md` (see the className below). Used to
 * work out how wide `object-cover` actually renders the photo, for `sizes`. */
const MOBILE_HEIGHT_PX = 620;
const DESKTOP_HEIGHT_VH = 85;

const aspect = (width: number | null, height: number | null) => (width && height ? width / height : null);

/** docs/design/storefront.md §5 item 1 — full-bleed image (620px mobile, 85vh desktop), optional
 * separate mobile crop, eyebrow+H1 overlay top-left, full-width outlined-to-filled CTA bottom.
 *
 * The photo is the homepage's LCP element. One `<picture>` (art direction) rather than two
 * next/image `priority` images toggled by CSS: those preloaded BOTH crops on every device, a
 * hidden 1600px file included. Here the browser fetches only the crop for its viewport, and picks
 * the size from the pre-generated 400/800/1600 set, plus 2400/3200 where the upload had the pixels
 * for them (next/image can't emit a srcset with
 * `images.unoptimized`, see next.config.ts). The box size is fixed by the section, so the photo
 * arriving never shifts layout. */
export function HeroSection({ hero }: { hero: ResolvedHero }) {
  const base = hero.image ? getStoragePublicBaseUrl() : null;
  const image = hero.image;
  const hasMobileCrop = Boolean(image?.mobileStorageKey);
  const desktopAspect = image ? aspect(image.width, image.height) : null;
  const mobileAspect = image ? aspect(image.mobileWidth, image.mobileHeight) : null;
  const desktopSizes = buildCoverSizes(desktopAspect, { value: DESKTOP_HEIGHT_VH, unit: "vh" });
  // Without a mobile crop the one photo serves every viewport, so its `sizes` switches at `md`.
  const fallbackSizes = hasMobileCrop
    ? buildCoverSizes(mobileAspect, { value: MOBILE_HEIGHT_PX, unit: "px" })
    : `${DESKTOP_MEDIA} ${desktopSizes}, ${buildCoverSizes(desktopAspect, { value: MOBILE_HEIGHT_PX, unit: "px" })}`;
  return (
    <section className="relative h-[620px] w-full overflow-hidden bg-surface md:h-[85vh]">
      {image && base && (
        <picture>
          {image.mobileStorageKey && (
            <source
              media={DESKTOP_MEDIA}
              srcSet={buildContentImageSrcSet(base, image.storageKey, { width: image.width, height: image.height, sizes: image.sizes })}
              sizes={desktopSizes}
            />
          )}
          <img
            src={storageImageUrl(image.mobileStorageKey ?? image.storageKey, 1600)}
            srcSet={
              image.mobileStorageKey
                ? buildContentImageSrcSet(base, image.mobileStorageKey, { width: image.mobileWidth, height: image.mobileHeight, sizes: image.mobileSizes })
                : buildContentImageSrcSet(base, image.storageKey, { width: image.width, height: image.height, sizes: image.sizes })
            }
            sizes={fallbackSizes}
            alt={image.altText}
            fetchPriority="high"
            loading="eager"
            className="absolute inset-0 size-full object-cover"
          />
        </picture>
      )}
      <div className="absolute inset-0 flex flex-col justify-between p-4 md:p-6">
        <div className="flex max-w-md flex-col gap-2">
          {hero.eyebrow && <Eyebrow>{hero.eyebrow}</Eyebrow>}
          <h1 className="font-serif text-[40px] leading-[1.05] font-light whitespace-pre-line text-ink">{hero.headline}</h1>
        </div>
        {hero.ctaLabel && (
          <HeroCtaLink href={hero.ctaHref} className="w-full">
            {hero.ctaLabel}
          </HeroCtaLink>
        )}
      </div>
    </section>
  );
}
