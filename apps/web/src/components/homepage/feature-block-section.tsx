import Link from "next/link";
import type { ResolvedFeatureBlock } from "@/lib/content/homepage-resolve";
import { getStoragePublicBaseUrl } from "@/lib/storage/public-url";
import { buildFeatureBlockPicture } from "@/lib/content/feature-block-picture";
import { cn } from "@ammari/ui";
import { Container } from "@/components/container";

/** docs/design/storefront.md §5 item 4 — large image, white caption bar: title (Cormorant 22px) +
 * subtitle, underlined "LIHAT" text-link to the linked product. */
export function FeatureBlockSection({ block }: { block: ResolvedFeatureBlock }) {
  const image = block.image;
  const picture = image ? buildFeatureBlockPicture(getStoragePublicBaseUrl(), image) : null;
  return (
    <section id="fitur-unggulan" className="scroll-mt-14">
      <div className="group/media relative h-[600px] w-full bg-image-bg">
        {image && picture && (
          // Below the fold, so lazy. The box is a fixed size (absolute fill, 600px tall at every
          // width), so the photo arriving never shifts layout. One <picture>: below `md` the
          // optional phone image ("Foto versi HP") instead of a narrow, scaled-up slice of the wide
          // desktop image; without one, the desktop image at every width as before. Each file's
          // srcset carries its real pixel widths and its own cover `sizes`
          // (lib/content/feature-block-picture.ts).
          <picture>
            {picture.source && <source media={picture.source.media} srcSet={picture.source.srcSet} sizes={picture.source.sizes} />}
            <img
              src={picture.img.src}
              srcSet={picture.img.srcSet}
              sizes={picture.img.sizes}
              width={picture.img.width}
              height={picture.img.height}
              alt={image.altText}
              loading="lazy"
              decoding="async"
              className={cn("absolute inset-0 size-full object-cover", block.href && "transition-opacity duration-200 motion-reduce:transition-none group-hover/media:opacity-90")}
            />
          </picture>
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
          <Link href={block.href} className="shrink-0 text-[13px] font-normal tracking-[0.12em] text-ink uppercase underline underline-offset-4">
            {block.ctaLabel}
          </Link>
        )}
      </Container>
    </section>
  );
}
