// Mirrors apps/admin's own image pipeline exactly (apps/admin/src/lib/products/image-keys.ts /
// image-processing.ts) — apps/web never uploads, deletes, or holds S3 credentials (docs/plans/
// storefront-cms.md's "Image uploads" section), it only ever reads `storageKey` off the DB and
// builds a public URL by string concatenation, same shape `S3StorageClient.publicUrl()` returns
// (`${publicBaseUrl}/${key}`) — kept local rather than importing @ammari/storage, since this app
// never constructs a real storage client at all.
//
// Deliberately NOT a whole-file "server-only" module: `storageImageUrl` (which reads
// `process.env.STORAGE_PUBLIC_BASE_URL` directly) is for SERVER components only, but the PDP's
// colour/gallery picker (product-purchase-panel.tsx) is a CLIENT component that needs to build
// the same URLs as the shopper switches colours — and `STORAGE_PUBLIC_BASE_URL` is deliberately
// NOT a `NEXT_PUBLIC_` var (same "built once, deployed environment-neutral" reasoning
// lib/cart-flag.ts's own doc comment gives), so it's never inlined into the client bundle. The
// server resolves it ONCE (`getStoragePublicBaseUrl()`, called from a Server Component) and
// passes the plain string down as a prop; the client then uses `buildImageUrl` below, a pure
// function with no env access at all, to build URLs from that already-resolved base.

export const IMAGE_SIZES = [400, 800, 1600] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

/** Retina widths apps/admin generates for homepage content images (hero / feature block) only,
 * and only when the original is large enough. Whether a given image has them is recorded on its
 * `ContentImage` JSON (`sizes`), never guessed — a missing file would be a broken srcset candidate. */
export const RETINA_IMAGE_SIZES = [2400, 3200] as const;
export type ContentImageSize = ImageSize | (typeof RETINA_IMAGE_SIZES)[number];
const CONTENT_IMAGE_SIZES: readonly ContentImageSize[] = [...IMAGE_SIZES, ...RETINA_IMAGE_SIZES];

/** Server-only — reads `STORAGE_PUBLIC_BASE_URL` directly. Call from a Server Component only; a
 * Client Component that needs to build image URLs itself (the PDP's colour picker) receives the
 * resolved base as a plain string prop instead (see this module's own doc comment above). */
export function getStoragePublicBaseUrl(): string {
  const base = process.env.STORAGE_PUBLIC_BASE_URL;
  if (!base) {
    throw new Error(
      "STORAGE_PUBLIC_BASE_URL is not set — required to render any product/content image. " +
        "Fill it in apps/web/.env (see .env.example), matching apps/admin's own storage config.",
    );
  }
  return base.replace(/\/+$/, "");
}

/** This deploy's own object key prefix ("" on prod, "dev/" on dev), the same S3_KEY_PREFIX apps/admin
 * writes under. apps/web holds no S3 credentials, but this one value is needed to refuse a blog
 * image key that belongs to another deploy (lib/content/blog-body.ts): the keys stored in the body
 * and cover are only checked for SHAPE by the sanitizer. Unset = "" (prod's value), so a dev deploy
 * must set it in web.env or its blog photos are not shown. Server-only (not NEXT_PUBLIC_). */
export function getStorageKeyPrefix(): string {
  return process.env.S3_KEY_PREFIX ?? "";
}

/** Pure — no env access, safe to call from a Client Component. `storageKey` is the directory-like
 * prefix stored on `product_images`/a homepage section's `ContentImage`, WITHOUT a size or
 * extension (buildImageStorageKey/buildContentImageStorageKey in apps/admin); this appends the
 * one size suffix apps/admin's own `buildImageObjectKey` uses. */
export function buildImageUrl(base: string, storageKey: string, size: ContentImageSize = 1600): string {
  return `${base}/${storageKey}/${size}.webp`;
}

/** A `srcset` over the pre-generated sizes, for an `<img>` the browser picks the file for itself
 * (next/image can't: `images.unoptimized` makes it emit no srcset and drop a passed one, see
 * docs/plans/pdp-gallery.md §5). Pure, same as `buildImageUrl`. */
export function buildImageSrcSet(base: string, storageKey: string, sizes: readonly ImageSize[]): string {
  return sizes.map((size) => `${buildImageUrl(base, storageKey, size)} ${size}w`).join(", ");
}

/** Convenience for Server Components (the homepage sections, the PDP's own static metadata/
 * JSON-LD, the related-products tiles) — resolves the base URL AND builds the full URL in one
 * call. Never call this from a Client Component (see this module's own doc comment). */
export function storageImageUrl(storageKey: string, size: ImageSize = 1600): string {
  return buildImageUrl(getStoragePublicBaseUrl(), storageKey, size);
}


/** The widths that exist for a content image. `undefined`/`null` = uploaded before retina variants
 * existed, i.e. exactly the three base sizes. Unknown numbers are dropped (the JSON is untrusted
 * input here), and the result is ascending. */
export function resolveContentImageSizes(sizes: readonly number[] | null | undefined): ContentImageSize[] {
  if (!sizes) return [...IMAGE_SIZES];
  const known = CONTENT_IMAGE_SIZES.filter((size) => sizes.includes(size));
  return known.length > 0 ? known : [...IMAGE_SIZES];
}

export interface ContentImageDimensions {
  width: number | null;
  height: number | null;
  sizes: readonly number[] | null | undefined;
}

/** Pixel width of one variant. Variant names cap the LONG edge (`fit: "inside"` in apps/admin), so
 * a portrait crop's "1600" file is narrower than 1600 — the `w` descriptor must be the real
 * width or the browser mis-picks. Dimensions unknown -> the nominal size. */
export function contentVariantWidth(size: number, width: number | null, height: number | null): number {
  if (!width || !height) return size;
  return Math.round(width * Math.min(1, size / Math.max(width, height)));
}

/** `srcset` over only the variants that exist. Variants that resolve to the same pixel width (a
 * small original, where several sizes are the original resized to itself) are collapsed to the
 * smallest name. Pure, like the other builders. */
export function buildContentImageSrcSet(base: string, storageKey: string, image: ContentImageDimensions): string {
  const seen = new Set<number>();
  const entries: string[] = [];
  for (const size of resolveContentImageSizes(image.sizes)) {
    const descriptor = contentVariantWidth(size, image.width, image.height);
    if (seen.has(descriptor)) continue;
    seen.add(descriptor);
    entries.push(`${buildImageUrl(base, storageKey, size)} ${descriptor}w`);
  }
  return entries.join(", ");
}

/** `sizes` for a full-bleed `object-cover` image in a box of fixed height. The box is always 100vw
 * wide, but cover scales the image to fill BOTH axes, so when the box is tall relative to the
 * viewport (a phone) the image is rendered wider than the viewport: `height * aspect`. Report the
 * larger, otherwise the browser under-fetches on exactly the screens that look soft. */
export function buildCoverSizes(aspectRatio: number | null, height: { value: number; unit: "px" | "vh" }): string {
  if (!aspectRatio || !Number.isFinite(aspectRatio) || aspectRatio <= 0) return "100vw";
  const rendered = Math.round(height.value * aspectRatio * 10) / 10;
  return `max(100vw, ${rendered}${height.unit})`;
}
