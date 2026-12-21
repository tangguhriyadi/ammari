import type { VideoExtension } from "./validation";

// Object keys for videos, same `{prefix}` scheme as images (lib/products/image-keys.ts).
// Source (private bucket): {prefix}video-sources/{id}/source.{ext}
// Renditions (public bucket): {prefix}videos/{id}/{720,1080}.{mp4,webm}
// Poster (public bucket): {prefix}videos/{id}/poster-{token}/{400,800,1600}.webp + 1600.jpg —
// a new token per poster, so a replaced poster never reuses an immutable-cached URL.

export function buildVideoSourceKey(params: { keyPrefix: string; videoId: string; extension: VideoExtension }): string {
  return `${params.keyPrefix}video-sources/${params.videoId}/source.${params.extension}`;
}

export function buildVideoStorageKey(params: { keyPrefix: string; videoId: string }): string {
  return `${params.keyPrefix}videos/${params.videoId}`;
}

export function buildVideoPosterKey(storageKey: string, token: string): string {
  return `${storageKey}/poster-${token}`;
}

export function buildVideoObjectKey(storageKey: string, file: string): string {
  return `${storageKey}/${file}`;
}

export const POSTER_WEBP_SIZES = [400, 800, 1600] as const;
export const POSTER_JPEG_FILE = "1600.jpg";

/** Every public object one poster prefix owns. */
export function posterObjectKeys(posterKey: string): string[] {
  return [...POSTER_WEBP_SIZES.map((size) => `${posterKey}/${size}.webp`), `${posterKey}/${POSTER_JPEG_FILE}`];
}
