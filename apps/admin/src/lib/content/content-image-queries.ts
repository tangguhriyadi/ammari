import "server-only";
import { randomUUID } from "node:crypto";
import type { HomepageSectionKey } from "@ammari/db/schema";
import { getStorageClient, getStorageKeyPrefix } from "@/lib/storage";
import { buildHeroOgImageKey } from "@ammari/db/storefront-settings";
import { buildImageObjectKey } from "@/lib/products/image-keys";
import { IMAGE_SIZES, RETINA_IMAGE_SIZES, logUploadTiming, processUploadedImage, type ContentImageSize } from "@/lib/products/image-processing";
import { ActionError } from "@/lib/errors";
import { buildBlogImageStorageKey, buildContentImageStorageKey } from "./content-image-keys";

// ---------- Content image upload (docs/plans/storefront-cms.md, session 5) ----------
//
// Reuses the EXACT product-photo pipeline (processUploadedImage: magic-byte sniff, EXIF
// auto-rotate, strip-all-metadata, 3 WebP sizes; getStorageClient()) — only the storage key
// prefix differs (content-image-keys.ts's buildContentImageStorageKey, not products/image-keys's
// buildImageStorageKey). Unlike a product photo, a content image is never a DB row: the
// `ContentImage` JSON object embedded in a homepage section's `*_content` JSONB IS the record
// (see homepage-schemas.ts's contentImageSchema), so this module only ever touches object
// storage, never the database — orphan/reference-safety bookkeeping (deciding WHEN a storage key
// is no longer referenced by any draft/published content) lives in homepage.ts, which calls
// `deleteContentImageObjects` here only after its own DB transaction has committed, same
// "database state changes first, storage cleanup second" rule
// apps/admin/src/lib/products/image-queries.ts's deleteProductImage already follows.

export type ContentImageVariant = "desktop" | "mobile";

// Minimum dimensions for a full-bleed homepage image, enforced server-side (never just a client
// hint) — chosen so the image can actually fill a common desktop viewport (1280-1920px wide)
// without the existing pipeline's own 1600px max resize target ever upscaling it, while staying
// well below what would make an obviously-too-small graphic (a logo, an icon) look plausible as
// hero art. The mobile crop's minimum is portrait (taller than wide) — it exists specifically for
// a narrow viewport, where a wide desktop crop would need severe, awkward cropping instead.
export const MIN_CONTENT_IMAGE_DESKTOP_WIDTH = 1200;
export const MIN_CONTENT_IMAGE_DESKTOP_HEIGHT = 600;
export const MIN_CONTENT_IMAGE_MOBILE_WIDTH = 750;
export const MIN_CONTENT_IMAGE_MOBILE_HEIGHT = 1000;

export interface MinImageDimensions {
  width: number;
  height: number;
  /** Named in the "too small" message: "untuk <label>". */
  label: string;
}

function minDimensionsFor(variant: ContentImageVariant): MinImageDimensions {
  return variant === "mobile"
    ? { width: MIN_CONTENT_IMAGE_MOBILE_WIDTH, height: MIN_CONTENT_IMAGE_MOBILE_HEIGHT, label: "crop mobile" }
    : { width: MIN_CONTENT_IMAGE_DESKTOP_WIDTH, height: MIN_CONTENT_IMAGE_DESKTOP_HEIGHT, label: "gambar ini" };
}

function assertMinDimensions(min: MinImageDimensions, width: number, height: number): void {
  if (width < min.width || height < min.height) {
    throw new ActionError(
      `Gambar terlalu kecil untuk ${min.label}, minimal ${min.width}x${min.height} piksel ` +
        `(gambar yang diunggah berukuran ${width}x${height} piksel).`,
    );
  }
}

/** Same URL a fresh upload's `previewUrl` would have — used by each section's page.tsx to build
 * a preview URL for an already-saved `ContentImage` loaded from draftContent, so the editor form
 * always has something to render on first load without re-deriving the URL client-side. */
export function buildContentImagePreviewUrl(storageKey: string): string {
  return getStorageClient().publicUrl(buildImageObjectKey(storageKey, 800));
}

export interface UploadedContentImage {
  storageKey: string;
  width: number;
  height: number;
  /** Server-computed public URL (the 800px size) — the client never builds a storage URL
   * itself, same split apps/admin/src/lib/products/image-queries.ts's buildImageUrls draws for
   * product photos. */
  previewUrl: string;
  /** Every width that now exists in storage (long-edge caps, ascending) — the storefront builds its
   * srcset from this instead of guessing which retina files were generated. */
  sizes: number[];
}

/** Every size a content image can have, for deletion (a size that was never written is a no-op). */
const ALL_CONTENT_IMAGE_SIZES: readonly ContentImageSize[] = [...IMAGE_SIZES, ...RETINA_IMAGE_SIZES];

/** Processes + uploads one content image's 3 base WebP sizes (+ 2400/3200 retina when the original is that large) under a brand-new `imageId` — replacing
 * an image is always a NEW upload, never an overwrite of the old objects (docs/plans/
 * storefront-cms.md's "Image uploads": "replacing an image means uploading a new one (new
 * imageId, new objects in the bucket) and only then overwriting the old storageKey in the draft
 * JSON"). No DB access at all — the caller (a server action) embeds the returned `storageKey`
 * into the section's draft content on its own subsequent save. */
export async function uploadContentImage(input: {
  sectionKey: HomepageSectionKey;
  variant: ContentImageVariant;
  fileBuffer: Buffer;
}): Promise<UploadedContentImage> {
  return uploadImageObjects({
    fileBuffer: input.fileBuffer,
    minDimensions: minDimensionsFor(input.variant),
    timingLabel: `content image (${input.sectionKey}/${input.variant})`,
    buildStorageKey: (imageId) => buildContentImageStorageKey({ keyPrefix: getStorageKeyPrefix(), sectionKey: input.sectionKey, imageId }),
  });
}

/** Minimum size of an image inside a blog article's body (docs/plans/blog.md §4.2): it renders
 * at the text column's width (about 720px), so 600px wide is the smallest that does not look
 * soft. Lower than a cover, which runs full width. */
export const MIN_BLOG_INLINE_IMAGE_WIDTH = 600;
export const MIN_BLOG_INLINE_IMAGE_HEIGHT = 300;

/** A blog post's cover (the content minimums, desktop or mobile crop) or an inline body image,
 * stored under `content/blog/<postId>/<imageId>`. The caller checks the post exists first. */
export async function uploadBlogImage(input: {
  postId: string;
  kind: "cover" | "inline";
  variant: ContentImageVariant;
  fileBuffer: Buffer;
}): Promise<UploadedContentImage> {
  const minDimensions =
    input.kind === "inline"
      ? { width: MIN_BLOG_INLINE_IMAGE_WIDTH, height: MIN_BLOG_INLINE_IMAGE_HEIGHT, label: "foto di isi artikel" }
      : minDimensionsFor(input.variant);
  return uploadImageObjects({
    fileBuffer: input.fileBuffer,
    minDimensions,
    timingLabel: `blog image (${input.kind}/${input.variant})`,
    buildStorageKey: (imageId) => buildBlogImageStorageKey({ keyPrefix: getStorageKeyPrefix(), postId: input.postId, imageId }),
  });
}

async function uploadImageObjects(input: {
  fileBuffer: Buffer;
  minDimensions: MinImageDimensions;
  timingLabel: string;
  buildStorageKey: (imageId: string) => string;
}): Promise<UploadedContentImage> {
  const sharpStarted = performance.now();
  const processed = await processUploadedImage(input.fileBuffer, { includeRetina: true });
  const sharpMs = performance.now() - sharpStarted;
  assertMinDimensions(input.minDimensions, processed.width, processed.height);

  const storage = getStorageClient();
  const storageKey = input.buildStorageKey(randomUUID());

  const buffers: [ContentImageSize, Buffer][] = [
    ...IMAGE_SIZES.map((size): [ContentImageSize, Buffer] => [size, processed.sizes[size]]),
    ...RETINA_IMAGE_SIZES.flatMap((size): [ContentImageSize, Buffer][] => {
      const buffer = processed.retina[size];
      return buffer ? [[size, buffer]] : [];
    }),
  ];
  const putSizes: ContentImageSize[] = [];
  const s3Started = performance.now();
  try {
    for (const [size, buffer] of buffers) {
      await storage.put(buildImageObjectKey(storageKey, size), buffer, "image/webp");
      putSizes.push(size);
    }
  } catch {
    await deleteContentImageObjects(storageKey, putSizes);
    throw new ActionError("Gagal mengunggah gambar ke penyimpanan. Coba lagi.");
  }
  logUploadTiming(input.timingLabel, {
    sharpMs,
    s3Ms: performance.now() - s3Started,
    inputBytes: input.fileBuffer.length,
    outputBytes: buffers.reduce((sum, [, buffer]) => sum + buffer.length, 0),
  });

  return {
    storageKey,
    width: processed.width,
    height: processed.height,
    previewUrl: storage.publicUrl(buildImageObjectKey(storageKey, 800)),
    sizes: putSizes,
  };
}

/** Best-effort delete of every size object under one content image's storage key — mirrors
 * apps/admin/src/lib/products/image-queries.ts's deleteObjectsLogged for the same reason: object
 * storage isn't transactional, so a failure here just leaves an orphan for a future sweep,
 * logged (never silently swallowed) rather than failing the caller's own save/publish/discard. */
export async function deleteContentImageObjects(
  storageKey: string,
  sizes: readonly ContentImageSize[] = ALL_CONTENT_IMAGE_SIZES,
): Promise<void> {
  const storage = getStorageClient();
  await Promise.allSettled(
    sizes.map(async (size) => {
      try {
        await storage.delete(buildImageObjectKey(storageKey, size));
      } catch (error) {
        console.error(`failed to delete content image storage object ${storageKey} size ${size}:`, error);
      }
    }),
  );
}

/** Deletes every (de-duplicated) storage key no longer referenced by any draft/published
 * content — see homepage.ts's diffing logic for how this list is computed. Never throws: each
 * key's deletion is independently best-effort via deleteContentImageObjects above. Also removes
 * the Hero OG JPEG (hero-og-image.ts) that may sit next to the image's WebP sizes: deleting a key
 * that was never written (any non-Hero image) is a no-op on S3 and on the in-memory client. */
export async function cleanupOrphanedContentImages(storageKeys: readonly string[]): Promise<void> {
  const unique = [...new Set(storageKeys)];
  await Promise.allSettled(unique.map((key) => Promise.all([deleteContentImageObjects(key), deleteHeroOgImageObject(key)])));
}

async function deleteHeroOgImageObject(storageKey: string): Promise<void> {
  try {
    await getStorageClient().delete(buildHeroOgImageKey(storageKey));
  } catch (error) {
    console.error(`failed to delete hero OG image object for ${storageKey}:`, error);
  }
}
