import { CUTTING_SIZES, type CuttingSize } from "@ammari/db/schema";
import { PRODUCT_HIGHLIGHT_KEYS, PRODUCT_HIGHLIGHT_LABELS, type ProductHighlightKey } from "@ammari/db/highlights";
import type { StorefrontProduct, StorefrontSizeChartRow } from "@ammari/db/storefront";
import type { StorefrontPrice } from "./storefront-price";

// Pure data-mapping from the storefront read layer's `StorefrontProduct` shape into a
// render-ready view model for `/products/[slug]` — no DB, no JSX, isomorphic (used by both the
// server-rendered initial view and the client-side colour/size picker). Kept separate from the
// page component so it's unit-testable without a database (see product-view.test.ts).

export interface ProductGalleryImage {
  id: string;
  storageKey: string;
  altText: string;
  /** As uploaded, after EXIF rotation: the full-screen viewer shows the whole photo at its own
   * ratio (the page gallery always crops to 2:3). */
  width: number;
  height: number;
}

/** A product video in the gallery (docs/plans/hero-carousel-and-product-video.md §5). */
export interface ProductGalleryVideo {
  /** Public prefix of the renditions (`${storageKey}/${file}`). */
  storageKey: string;
  renditions: { file: string; mime: string; width: number; height: number }[];
  durationMs: number;
}

/** One entry of the PDP's flat gallery (docs/plans/pdp-gallery.md §2). A video entry carries its
 * POSTER as the image fields (`storageKey`, `width`, `height`), so the strip, the swipe track and
 * the viewer show the poster like any photo; only the main slot adds a player. */
export interface ProductGalleryItem extends ProductGalleryImage {
  /** `null` = general image (shown for every colour). */
  colorId: string | null;
  video?: ProductGalleryVideo;
}

/** A ready product video, as the view keeps it. */
export interface ProductVideoView extends ProductGalleryImage {
  /** General photos before it in the gallery. */
  position: number;
  video: ProductGalleryVideo;
  uploadedAt: string;
}

export interface ProductGallery {
  /** General images first, then each colour's images in swatch order, each group by `sortOrder`. */
  images: ProductGalleryItem[];
  /** Index of each colour's first image in `images`; absent for a colour with no photo. */
  colorStartIndex: Record<string, number>;
}

export interface ProductColorOption {
  id: string;
  name: string;
  hex: string | null;
}

export interface ProductSizeOption {
  size: CuttingSize;
  /** What "Tambah ke keranjang" adds. A SKU is a public product code, never stock or cost. */
  sku: string;
  available: boolean;
}

export interface ProductHighlightView {
  key: ProductHighlightKey;
  label: string;
}

export interface ProductView {
  id: string;
  name: string;
  slug: string;
  /** Resolved for this request by the page (storefront-price.ts), never inside a cache. */
  price: StorefrontPrice;
  storefrontDescription: string | null;
  careInstructions: string | null;
  allsizeFitNote: string | null;
  sizeMode: StorefrontProduct["sizeMode"];
  colors: ProductColorOption[];
  /** First colour in canonical order — the colour pre-selected when a shopper lands on the PDP
   * with no `?color=` in the URL. `null` only if the product somehow has no colours at all. */
  defaultColorId: string | null;
  highlights: ProductHighlightView[];
  sizeChart: StorefrontSizeChartRow[] | null;
  /** Images tagged to one specific colour, keyed by `fabricColorId`, each already sorted by
   * `sortOrder`. */
  imagesByColor: Record<string, ProductGalleryImage[]>;
  /** General images (`fabricColorId: null`): first in the PDP gallery, before every colour's own
   * images (see `buildProductGallery`). */
  generalImages: ProductGalleryImage[];
  /** Ready videos, merged among the general photos by `position` in the gallery. */
  videos: ProductVideoView[];
  /** `sizeMode: 'sized'` only — per-colour size availability, in `CUTTING_SIZES` canonical order.
   * `null` for an `all_size` product (nothing to tabulate; see `allsizeAvailableByColor`). */
  sizeOptionsByColor: Record<string, ProductSizeOption[]> | null;
  /** `sizeMode: 'all_size'` only — each colour's single ALLSIZE variant availability, keyed by
   * `fabricColorId`. `null` for a `sized` product. */
  allsizeAvailableByColor: Record<string, boolean> | null;
  /** `sizeMode: 'all_size'` only — each colour's single ALLSIZE variant SKU, keyed by
   * `fabricColorId`. `null` for a `sized` product. */
  allsizeSkuByColor: Record<string, string> | null;
  /** `true` when no active variant of any colour has stock. */
  soldOut: boolean;
}

/** Alt text for a photo with none stored: same wording apps/admin stores by default
 * (lib/products/alt-text.ts there), so a legacy null alt reads like every other photo. */
export function productImageAltText(productName: string, colorName: string | null): string {
  return colorName ? `${productName} warna ${colorName}` : productName;
}

/** A photo's alt on the storefront: the owner's own wording when they typed one, otherwise the
 * default ("<Product> warna <Colour>", what apps/admin stores when nobody typed anything) numbered
 * within its group: "<Product> warna <Colour> – foto <n>", so the photos of one colour don't all
 * read the same. `position` is 1-based within the colour's (or the general) photos. */
export function storefrontImageAltText(storedAlt: string | null, productName: string, colorName: string | null, position: number): string {
  const defaultAlt = productImageAltText(productName, colorName);
  const trimmed = storedAlt?.trim();
  if (trimmed && trimmed !== defaultAlt) return trimmed;
  return `${defaultAlt} – foto ${position}`;
}

function toGalleryImage(
  image: { id: string; storageKey: string; width: number; height: number },
  altText: string,
): ProductGalleryImage {
  return { id: image.id, storageKey: image.storageKey, altText, width: image.width, height: image.height };
}

/** "Video <Product> <n>": a video has no stored alt text, its poster is described by name. */
export function productVideoName(productName: string, position: number): string {
  return `Video ${productName} ${position}`;
}

function toVideoView(video: StorefrontProduct["videos"][number], productName: string, position: number): ProductVideoView {
  return {
    id: `video-${video.id}`,
    storageKey: video.posterStorageKey,
    altText: productVideoName(productName, position),
    // Unknown poster size (should not happen once ready): the video's own frame size, else 2:3.
    width: video.posterWidth ?? video.width ?? 1080,
    height: video.posterHeight ?? video.height ?? 1620,
    position: video.position,
    uploadedAt: video.uploadedAt,
    video: {
      storageKey: video.storageKey,
      renditions: video.renditions.map(({ file, mime, width, height }) => ({ file, mime, width, height })),
      durationMs: video.durationMs,
    },
  };
}

/** General photos with the videos placed among them: a video with `position` n comes after the
 * first n photos (clamped to the end); videos at the same position keep their given order. */
export function mergeGeneralMedia(photos: readonly ProductGalleryImage[], videos: readonly ProductVideoView[]): ProductGalleryItem[] {
  const items: ProductGalleryItem[] = [];
  // Clamped into 0..photos.length (whole numbers): a bad stored value moves a video, never drops it.
  const placeOf = (video: ProductVideoView) => Math.min(Math.max(0, Math.floor(video.position) || 0), photos.length);
  const pending = [...videos].sort((a, b) => placeOf(a) - placeOf(b));
  let next = 0;
  for (let photoIndex = 0; photoIndex <= photos.length; photoIndex += 1) {
    while (next < pending.length && placeOf(pending[next]!) === photoIndex) {
      const { id, storageKey, altText, width, height, video } = pending[next]!;
      items.push({ id, storageKey, altText, width, height, video, colorId: null });
      next += 1;
    }
    const photo = photos[photoIndex];
    if (photo) items.push({ ...photo, colorId: null });
  }
  return items;
}

/** `product.pricing` is ignored here: the page resolves it once per request and passes `price`. */
export function buildProductView(product: Omit<StorefrontProduct, "pricing">, price: StorefrontPrice): ProductView {
  const imagesByColor: Record<string, ProductGalleryImage[]> = {};
  const generalImages: ProductGalleryImage[] = [];
  const colorNameById = new Map(product.colors.map((color) => [color.id, color.name]));
  const positionByGroup = new Map<string | null, number>();
  for (const image of [...product.images].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const position = (positionByGroup.get(image.fabricColorId) ?? 0) + 1;
    positionByGroup.set(image.fabricColorId, position);
    const colorName = image.fabricColorId ? (colorNameById.get(image.fabricColorId) ?? null) : null;
    const view = toGalleryImage(image, storefrontImageAltText(image.altText, product.name, colorName, position));
    if (image.fabricColorId) {
      (imagesByColor[image.fabricColorId] ??= []).push(view);
    } else {
      generalImages.push(view);
    }
  }

  const colors: ProductColorOption[] = product.colors.map((color) => ({ id: color.id, name: color.name, hex: color.hex }));

  let sizeOptionsByColor: Record<string, ProductSizeOption[]> | null = null;
  let allsizeAvailableByColor: Record<string, boolean> | null = null;
  let allsizeSkuByColor: Record<string, string> | null = null;

  if (product.sizeMode === "all_size") {
    allsizeAvailableByColor = {};
    allsizeSkuByColor = {};
    for (const variant of product.variants) {
      if (variant.size !== "ALLSIZE") continue;
      allsizeAvailableByColor[variant.fabricColorId] = variant.available;
      allsizeSkuByColor[variant.fabricColorId] = variant.sku;
    }
  } else {
    sizeOptionsByColor = {};
    const variantsByColor = new Map<string, typeof product.variants>();
    for (const variant of product.variants) {
      const list = variantsByColor.get(variant.fabricColorId) ?? [];
      list.push(variant);
      variantsByColor.set(variant.fabricColorId, list);
    }
    for (const color of colors) {
      const variants = variantsByColor.get(color.id) ?? [];
      const variantBySize = new Map(variants.map((variant) => [variant.size, variant]));
      // Only sizes this colour has an ACTIVE variant for (`product.variants` is active-only) are
      // offered at all: a size never cut in this colour is absent, not shown as "habis". Of those,
      // `available` is stock > 0. Order: the size chart's own row order, then any remaining size
      // in canonical order (a variant whose size has no chart row must still be offered).
      const chartSizes = (product.sizeChart ?? []).map((row) => row.size);
      const orderedSizes = [...chartSizes, ...CUTTING_SIZES.filter((size) => !chartSizes.includes(size))];
      sizeOptionsByColor[color.id] = orderedSizes.flatMap((size) => {
        const variant = variantBySize.get(size);
        return variant ? [{ size: size as CuttingSize, sku: variant.sku, available: variant.available }] : [];
      });
    }
  }

  const highlights: ProductHighlightView[] = PRODUCT_HIGHLIGHT_KEYS.filter((key) => product.highlights.includes(key)).map((key) => ({
    key,
    label: PRODUCT_HIGHLIGHT_LABELS[key],
  }));

  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    price,
    storefrontDescription: product.storefrontDescription,
    careInstructions: product.careInstructions,
    allsizeFitNote: product.allsizeFitNote,
    sizeMode: product.sizeMode,
    colors,
    defaultColorId: colors[0]?.id ?? null,
    highlights,
    sizeChart: product.sizeChart,
    imagesByColor,
    generalImages,
    videos: (product.videos ?? []).map((video, index) => toVideoView(video, product.name, index + 1)),
    sizeOptionsByColor,
    allsizeAvailableByColor,
    allsizeSkuByColor,
    soldOut: !product.variants.some((variant) => variant.available),
  };
}

/** The first colour (canonical order, then any other tagged colour) that has photos of its own. */
function firstColorWithImages(view: ProductView): ProductGalleryImage[] {
  for (const color of view.colors) {
    const images = view.imagesByColor[color.id];
    if (images && images.length > 0) return images;
  }
  return Object.values(view.imagesByColor).find((images) => images.length > 0) ?? [];
}

/** The PDP's flat gallery (docs/plans/pdp-gallery.md §2): general images, then each colour's
 * images in swatch order (`view.colors`). Images of a colour without a swatch (deactivated) are
 * left out, unless they are the product's only photos: the gallery is never empty while the
 * product has any photo. Derived from the view rather than stored on it, so the client props
 * don't carry every image twice; pure, so server and client compute the same indexes. */
export function buildProductGallery(view: ProductView): ProductGallery {
  const images: ProductGalleryItem[] = mergeGeneralMedia(view.generalImages, view.videos);
  const colorStartIndex: Record<string, number> = {};
  const appendColor = (colorId: string) => {
    const colorImages = view.imagesByColor[colorId];
    if (!colorImages || colorImages.length === 0) return;
    colorStartIndex[colorId] = images.length;
    images.push(...colorImages.map((image) => ({ ...image, colorId })));
  };

  for (const color of view.colors) appendColor(color.id);
  if (images.length === 0) {
    for (const colorId of Object.keys(view.imagesByColor)) appendColor(colorId);
  }
  return { images, colorStartIndex };
}

/** Where the gallery starts on page load (owner decision, docs/plans/pdp-gallery.md §13 #2): a
 * valid `?color=` whose colour has photos starts on that colour's first photo; anything else
 * (no `?color=`, an unknown one, a colour without photos) starts on the first photo overall. */
export function initialGalleryIndex(view: ProductView, gallery: ProductGallery, requestedColorId: string | null): number {
  if (!requestedColorId || !view.colors.some((color) => color.id === requestedColorId)) return 0;
  return gallery.colorStartIndex[requestedColorId] ?? 0;
}

/** The product's one representative photo (OG image, JSON-LD): the first general image, else the
 * first colour's first image. `null` when the product has no photo at all, so the caller uses the
 * static placeholder instead. */
export function getPrimaryImage(view: ProductView): ProductGalleryImage | null {
  return view.generalImages[0] ?? firstColorWithImages(view)[0] ?? null;
}

/** Resolves the `?color=` query param against the product's actual colours — an unknown/stale
 * value (a colour that was deactivated after the link was shared, or a typo'd id) falls back to
 * `defaultColorId`, never renders a blank/broken selection. */
export function resolveSelectedColorId(view: ProductView, requestedColorId: string | null): string | null {
  if (requestedColorId && view.colors.some((color) => color.id === requestedColorId)) return requestedColorId;
  return view.defaultColorId;
}

/** The first in-stock size of a colour in the product's size order (`sizeOptionsByColor` is
 * already in that order), or `null` for an all_size product, an unknown colour, or a colour with
 * every size habis. */
export function firstInStockSize(view: ProductView, colorId: string | null): string | null {
  if (!colorId || view.sizeMode !== "sized") return null;
  return view.sizeOptionsByColor?.[colorId]?.find((option) => option.available)?.size ?? null;
}

/** The size to show after the colour changes to `colorId`: the buyer's `currentSize` when it is
 * still in stock in that colour (never overridden otherwise), else the colour's first in-stock
 * size, else `null` (nothing selected: the colour is sold out). */
export function sizeForColor(view: ProductView, colorId: string | null, currentSize: string | null): string | null {
  if (!colorId || view.sizeMode !== "sized") return null;
  const options = view.sizeOptionsByColor?.[colorId] ?? [];
  if (currentSize && options.some((option) => option.size === currentSize && option.available)) return currentSize;
  return firstInStockSize(view, colorId);
}

/** The colour and size selected on first load. A valid `?color=` is explicit and always wins
 * (even when that colour is sold out: the page then shows it sold out, nothing selected). With no
 * usable `?color=` the first colour with any in-stock size is chosen, falling back to the first
 * colour when nothing is in stock. The URL carries no size. */
export function resolveInitialSelection(view: ProductView, requestedColorId: string | null): { colorId: string | null; size: string | null } {
  const requested = requestedColorId && view.colors.some((color) => color.id === requestedColorId) ? requestedColorId : null;
  const colorId = requested ?? view.colors.find((color) => firstInStockSize(view, color.id) !== null)?.id ?? view.defaultColorId;
  return { colorId, size: firstInStockSize(view, colorId) };
}
