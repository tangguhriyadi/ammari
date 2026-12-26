import type { BlogCoverImage } from "@ammari/db/blog-rules";
import { buildBlogCoverPicture, hasBlogMobileCover, type BlogCoverLayout } from "@/lib/content/blog-picture";
import { getStorageKeyPrefix, getStoragePublicBaseUrl } from "@/lib/storage/public-url";
import { cn } from "@ammari/ui";

// The cover in a box of FIXED aspect ratio (so the photo arriving shifts nothing: CLS 0), photo
// `object-cover` inside it. The post's cover and the listing's hero card are the LCP element: eager,
// `fetchPriority="high"`. Grid cards are lazy. With a phone crop the box turns portrait (4:5) below
// `md`; without one the same wide box serves every width.
//
// Tailwind needs these class names written out in full, so no string building.
const ASPECT: Record<BlogCoverLayout, { withMobile: string; plain: string }> = {
  post: { withMobile: "aspect-[4/5] md:aspect-video", plain: "aspect-video" },
  hero: { withMobile: "aspect-[4/5] md:aspect-[21/9]", plain: "aspect-video md:aspect-[21/9]" },
  card: { withMobile: "aspect-[4/3]", plain: "aspect-[4/3]" },
};

export function BlogCover({ cover, layout, priority = false, className }: { cover: BlogCoverImage | null; layout: BlogCoverLayout; priority?: boolean; className?: string }) {
  const keyPrefix = getStorageKeyPrefix();
  const picture = cover ? buildBlogCoverPicture(getStoragePublicBaseUrl(), cover, layout, keyPrefix) : null;
  if (cover && !picture) console.warn("blog: a cover image key is not under this deploy's S3_KEY_PREFIX; showing no photo", { key: cover.storageKey });
  const aspect = cover && hasBlogMobileCover(cover, keyPrefix) ? ASPECT[layout].withMobile : ASPECT[layout].plain;
  return (
    <div className={cn("relative w-full overflow-hidden bg-image-bg", aspect, className)} data-testid={`blog-cover-${layout}`}>
      {cover && picture && (
        <picture>
          {picture.source && <source media={picture.source.media} srcSet={picture.source.srcSet} sizes={picture.source.sizes} />}
          <img
            src={picture.img.src}
            srcSet={picture.img.srcSet}
            sizes={picture.img.sizes}
            width={picture.img.width}
            height={picture.img.height}
            alt={cover.altText}
            {...(priority ? { fetchPriority: "high" as const, loading: "eager" as const } : { loading: "lazy" as const })}
            decoding="async"
            className="absolute inset-0 size-full object-cover"
          />
        </picture>
      )}
    </div>
  );
}
