// Upload limits for product and hero videos (docs/plans/hero-carousel-and-product-video.md §3.1).
// Pure: shared by the server action (authoritative) and the browser (early, friendlier refusal).

export const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
export const MAX_VIDEO_DURATION_MS = 60_000;
/** ffprobe reports container duration with a little slack (rounding, a trailing frame). */
export const VIDEO_DURATION_TOLERANCE_MS = 500;
export const MAX_PRODUCT_VIDEOS = 3;

export const VIDEO_EXTENSIONS = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
} as const;
export type VideoExtension = keyof typeof VIDEO_EXTENSIONS;
export type VideoContentType = (typeof VIDEO_EXTENSIONS)[VideoExtension];

export const VIDEO_ACCEPT_ATTRIBUTE = "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";

export type VideoUploadValidation =
  | { ok: true; extension: VideoExtension; contentType: VideoContentType; bytes: number }
  | { ok: false; error: string };

const TYPE_ERROR = "Format video harus MP4, MOV, atau WebM.";

/** Validates what the browser declares. The extension decides the type (browsers report an empty
 * or odd MIME type for .mov on some systems); a declared MIME type that contradicts it is refused.
 * The real content is checked later by ffprobe in the job, never trusted from here. */
export function validateVideoUploadRequest(input: { fileName: string; contentType: string; bytes: number }): VideoUploadValidation {
  const match = /\.([A-Za-z0-9]+)$/.exec(input.fileName.trim());
  const extension = match?.[1]?.toLowerCase();
  if (!extension || !Object.hasOwn(VIDEO_EXTENSIONS, extension)) return { ok: false, error: TYPE_ERROR };
  const ext = extension as VideoExtension;
  const contentType = VIDEO_EXTENSIONS[ext];
  const declared = input.contentType.trim().toLowerCase();
  if (declared !== "" && declared !== "application/octet-stream" && declared !== contentType) return { ok: false, error: TYPE_ERROR };
  if (!Number.isSafeInteger(input.bytes) || input.bytes <= 0) return { ok: false, error: "File video kosong atau tidak terbaca." };
  if (input.bytes > MAX_VIDEO_BYTES) return { ok: false, error: "Ukuran video maksimal 300 MB." };
  return { ok: true, extension: ext, contentType, bytes: input.bytes };
}

/** Duration check (ms from ffprobe or from the browser's own metadata read). */
export function validateVideoDuration(durationMs: number): string | null {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return "Durasi video tidak terbaca.";
  if (durationMs > MAX_VIDEO_DURATION_MS + VIDEO_DURATION_TOLERANCE_MS) return "Durasi video maksimal 60 detik.";
  return null;
}
