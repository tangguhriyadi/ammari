// "Ganti poster" file rules, shared by the browser guard (poster-replace-button.tsx) and the server
// action (videos/actions.ts). Pure, no browser or Node APIs.
//
// A poster goes the same way as a product photo: picked (at most 20 MB, JPEG/PNG/WebP), downscaled
// in the browser to a 2400 px long edge (lib/products/client-image-resize.ts), then sent to a
// Server Action as one file, where the server pipeline (processUploadedImage: content sniffing,
// EXIF rotation, metadata stripped, WebP variants) does the real work. The downscale keeps the
// request far under the Server Action body limit (next.config.ts) whatever the original size.

export const POSTER_MAX_FILE_BYTES = 20 * 1024 * 1024;

/** What may actually be sent after the downscale: the server image pipeline's own cap
 * (lib/products/image-processing.ts MAX_UPLOAD_FILE_SIZE_BYTES, kept in sync by hand: that module is
 * server-only). Only reached when the browser could not downscale the picked image. */
export const POSTER_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const POSTER_ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const POSTER_ACCEPT_ATTRIBUTE = POSTER_ACCEPTED_TYPES.join(",");

export const POSTER_TYPE_ERROR = "Format gambar harus JPG, PNG, atau WebP.";
export const POSTER_SIZE_ERROR = "Ukuran gambar maksimal 20 MB.";
export const POSTER_UPLOAD_TOO_LARGE_ERROR = "Gambar ini tidak bisa diperkecil otomatis. Simpan ulang sebagai JPG yang lebih kecil, lalu coba lagi.";
/** Any unexpected failure (network, server error): shown on the video card, never the error page. */
export const POSTER_GENERIC_ERROR = "Gagal mengganti poster. Coba lagi.";

/** The picked file, before anything is sent. Null when it may go ahead. */
export function validatePosterFile(file: { size: number; type: string }): string | null {
  if (!(POSTER_ACCEPTED_TYPES as readonly string[]).includes(file.type)) return POSTER_TYPE_ERROR;
  if (file.size <= 0 || file.size > POSTER_MAX_FILE_BYTES) return POSTER_SIZE_ERROR;
  return null;
}

/** The (downscaled) file about to be sent. Null when it may go ahead. */
export function validatePosterUpload(file: { size: number }): string | null {
  return file.size > POSTER_MAX_UPLOAD_BYTES ? POSTER_UPLOAD_TOO_LARGE_ERROR : null;
}
