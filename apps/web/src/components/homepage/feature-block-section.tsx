import Link from "next/link";
import type { ResolvedFeatureBlock } from "@/lib/content/homepage-resolve";
import { buildContentImageSrcSet, buildCoverSizes, getStoragePublicBaseUrl, storageImageUrl } from "@/lib/storage/public-url";
import { cn } from "@ammari/ui";
import { Container } from "@/components/container";

/** The image box is full-bleed (no Container) and a fixed 600px tall at every breakpoint. */
const IMAGE_HEIGHT_PX = 600;

/** docs/design/storefront.md §5 item 4 — large image, white caption bar: title (Cormorant 22px) +
 * subtitle, underlined "LIHAT" text-link to the linked product. */
export function FeatureBlockSection({ block }: { block: ResolvedFeatureBlock }) {
  const image = block.image;
  const base = image ? getStoragePublicBaseUrl() : null;
  return (
    <section>
      <div className="group/media relative h-[600px] w-full bg-image-bg">
        {image && base && (
          // Below the fold, so lazy. The box is a fixed size (absolute fill), so the photo arriving
          // never shifts layout; width/height just reserve the intrinsic ratio. The photo is as wide
          // as the viewport, or wider on a phone where `object-cover` scales it up to the 600px height.
          // eslint-disable-next-line @next/next/no-img-element -- images.unoptimized: next/image would drop the srcset (see next.config.ts)
          <img
            src={storageImageUrl(image.storageKey, 1600)}
            srcSet={buildContentImageSrcSet(base, image.storageKey, { width: image.width, height: image.height, sizes: image.sizes })}
            sizes={buildCoverSizes(image.width && image.height ? image.width / image.height : null, { value: IMAGE_HEIGHT_PX, unit: "px" })}
            width={image.width ?? undefined}
            height={image.height ?? undefined}
            alt={image.altText}
            loading="lazy"
            decoding="async"
            className={cn("absolute inset-0 size-full object-cover", block.href && "transition-opacity duration-200 motion-reduce:transition-none group-hover/media:opacity-90")}
          />
        )}
        {/* Same `block.href` as the text button below, so the two can't diverge. The button stays the
         * one accessible link: this overlay is out of the tab order and hidden from screen readers. */}
        {block.href && <Link href={block.href} tabIndex={-1} aria-hidden="true" data-testid="feature-block-image-link" className="absolute inset-0 z-10 cursor-pointer" />}
      </div>
      <Container className="flex items-center justify-between gap-4 bg-bg py-5">
        <div className="flex flex-col gap-1">
          <h3 className="font-serif text-[22px] font-normal text-ink">{block.title}</h3>
          <p className="text-[15px] text-ink-muted">{block.subtitle}</p>
        </div>
        {block.href && (
          <Link href={block.href} className="shrink-0 text-sm font-medium tracking-[0.16em] text-ink uppercase underline underline-offset-4">
            {block.ctaLabel}
          </Link>
        )}
      </Container>
    </section>
  );
}
