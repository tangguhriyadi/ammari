import type { MediaVideoStatus } from "@ammari/db/schema";

// The video job's state machine (docs/plans/hero-carousel-and-product-video.md §3.3). Pure: every
// DB write in queries.ts / processor.ts applies a transition decided here, as a conditional
// UPDATE on the expected current status.

export const MAX_PROCESSING_ATTEMPTS = 3;
/** A processing lease older than this is considered abandoned (the job crashed or was killed). */
export const PROCESSING_LEASE_MS = 20 * 60 * 1000;
/** An upload never completed after this long is failed by the job. */
export const ABANDONED_UPLOAD_MS = 24 * 60 * 60 * 1000;

export type VideoEvent =
  | { type: "uploadCompleted" }
  | { type: "uploadAbandoned" }
  | { type: "transcoded" }
  | { type: "permanentError"; reason: string }
  | { type: "transientError"; attempts: number }
  | { type: "retryRequested" };

export type VideoTransition =
  | { ok: true; status: MediaVideoStatus; failureReason: string | null; clearLease: boolean }
  | { ok: false };

export const RETRIES_EXHAUSTED_REASON = "Gagal memproses video. Coba lagi.";
export const UPLOAD_ABANDONED_REASON = "Unggahan video tidak selesai. Unggah ulang.";

export function nextVideoState(current: MediaVideoStatus, event: VideoEvent): VideoTransition {
  switch (event.type) {
    case "uploadCompleted":
      return current === "uploading" ? { ok: true, status: "processing", failureReason: null, clearLease: true } : { ok: false };
    case "uploadAbandoned":
      return current === "uploading" ? { ok: true, status: "failed", failureReason: UPLOAD_ABANDONED_REASON, clearLease: true } : { ok: false };
    case "transcoded":
      return current === "processing" ? { ok: true, status: "ready", failureReason: null, clearLease: true } : { ok: false };
    case "permanentError":
      return current === "processing" ? { ok: true, status: "failed", failureReason: event.reason, clearLease: true } : { ok: false };
    case "transientError":
      if (current !== "processing") return { ok: false };
      return event.attempts >= MAX_PROCESSING_ATTEMPTS
        ? { ok: true, status: "failed", failureReason: RETRIES_EXHAUSTED_REASON, clearLease: true }
        : { ok: true, status: "processing", failureReason: null, clearLease: true };
    case "retryRequested":
      return current === "failed" ? { ok: true, status: "processing", failureReason: null, clearLease: true } : { ok: false };
  }
}

/** What the storefront may show: ready only. */
export function isVideoPublic(status: MediaVideoStatus): boolean {
  return status === "ready";
}
