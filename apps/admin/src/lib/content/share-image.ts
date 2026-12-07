import "server-only";
import { randomUUID } from "node:crypto";
import { buildShareImageKey, HERO_OG_IMAGE_HEIGHT, HERO_OG_IMAGE_WIDTH } from "@ammari/db/storefront-settings";
import { getStorageClient, getStorageKeyPrefix } from "@/lib/storage";
import { processUploadedImage } from "@/lib/products/image-processing";
import { ActionError } from "@/lib/errors";
import { renderHeroOgJpeg } from "./hero-og-image";

// ---------- Share image (Pengaturan Toko → "Gambar saat dibagikan") ----------
//
// The owner's own og:image for "/" and every non-product page, taking priority over the
// Hero-derived one (hero-og-image.ts). Same validation pipeline as every other upload
// (processUploadedImage: magic bytes, EXIF rotate, metadata stripped), then the same 1200x630
// centre-cropped JPEG renderer the Hero OG uses. Uploaded immediately, referenced only once the
// form is saved: an upload that is never saved is an orphaned object, the same accepted tradeoff
// as content images (content-image-field.tsx).

export interface UploadedShareImage {
  key: string;
  previewUrl: string;
}

export function shareImagePreviewUrl(key: string): string {
  return getStorageClient().publicUrl(key);
}

export async function uploadShareImage(fileBuffer: Buffer): Promise<UploadedShareImage> {
  const processed = await processUploadedImage(fileBuffer);
  if (processed.width < HERO_OG_IMAGE_WIDTH || processed.height < HERO_OG_IMAGE_HEIGHT) {
    throw new ActionError(
      `Gambar terlalu kecil, minimal ${HERO_OG_IMAGE_WIDTH}x${HERO_OG_IMAGE_HEIGHT} piksel ` +
        `(gambar yang diunggah berukuran ${processed.width}x${processed.height} piksel).`,
    );
  }
  const jpeg = await renderHeroOgJpeg(processed.sizes[1600]);
  const key = buildShareImageKey(getStorageKeyPrefix(), randomUUID());
  try {
    await getStorageClient().put(key, jpeg, "image/jpeg");
  } catch (error) {
    console.error("share-image: upload to storage failed", error);
    throw new ActionError("Gagal mengunggah gambar ke penyimpanan. Coba lagi.");
  }
  return { key, previewUrl: shareImagePreviewUrl(key) };
}
