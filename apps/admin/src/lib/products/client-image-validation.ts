// Shared by ContentImageField and the blog editor's photo dialog, kept in its own small module so
// the plain rich-text editors do not pull the image field in with it.

// Mirrors use-photo-staging.ts's own client-side check — an immediate, specific Indonesian
// message for the common case, before ever reaching the network. The server (processUploadedImage
// via content-image-queries.ts) re-validates independently by content-sniffing the actual bytes,
// so this is a UX nicety only, never the real guard.
const ACCEPTED_CLIENT_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_CLIENT_FILE_SIZE_BYTES = 10 * 1024 * 1024;

export function clientValidationError(file: File): string | null {
  if (!ACCEPTED_CLIENT_TYPES.includes(file.type)) {
    // Covers the iOS/iPadOS edge case too: accept="image/jpeg,image/png,image/webp" on the
    // <input> below makes Safari hand over a transcoded JPEG for a HEIC photo picked from the
    // library, but a HEIC opened directly via the Files app can still arrive as image/heic/heif
    // — this is the clear Indonesian rejection for exactly that case, not a server error.
    return "Format file harus JPEG, PNG, atau WebP. Foto HEIC dari iPhone/iPad akan otomatis diubah ke JPEG saat dipilih dari Galeri. Jika masih gagal, coba ekspor foto sebagai JPEG terlebih dahulu.";
  }
  if (file.size > MAX_CLIENT_FILE_SIZE_BYTES) {
    return "Ukuran file maksimal 10 MB.";
  }
  return null;
}
