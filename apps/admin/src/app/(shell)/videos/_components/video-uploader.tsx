"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Badge, Button } from "@ammari/ui";
import type { AdminVideoRow } from "@/lib/videos/queries";
import { VIDEO_ACCEPT_ATTRIBUTE, validateVideoDuration, validateVideoUploadRequest } from "@/lib/videos/validation";
import { completeVideoUploadAction, getVideoStatusesAction, startVideoUploadAction } from "../actions";

// Direct-to-storage video upload (docs/plans/hero-carousel-and-product-video.md §3.1): validate in
// the browser (type, size, duration from the file's own metadata), ask the server for a presigned
// PUT, send the file straight to storage with a progress bar, then tell the server it arrived. The
// admin server never receives the video bytes.

export type VideoOwnerInput = { kind: "product"; productId: string } | { kind: "hero" } | { kind: "home_video" };

/** Reads the duration from the file's metadata without uploading anything. Null if the browser
 * cannot decode it (e.g. some .mov codecs on Chrome): the server-side ffprobe check still applies. */
function readDurationMs(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      video.removeAttribute("src");
      resolve(value);
    };
    const timer = window.setTimeout(() => done(null), 8000);
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done(Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : null);
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      done(null);
    };
    video.src = url;
  });
}

function putWithProgress(url: string, headers: Record<string, string>, file: File, onProgress: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`upload status ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("network error"));
    xhr.onabort = () => reject(new Error("aborted"));
    xhr.send(file);
  });
}

export function VideoUploadButton({
  owner,
  onUploaded,
  disabled,
  label = "Unggah video",
}: {
  owner: VideoOwnerInput;
  onUploaded: (videoId: string) => void;
  disabled?: boolean;
  label?: string;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleFile(file: File) {
    setError(null);
    const check = validateVideoUploadRequest({ fileName: file.name, contentType: file.type, bytes: file.size });
    if (!check.ok) return setError(check.error);
    setStatus("Memeriksa video...");
    const durationMs = await readDurationMs(file);
    if (durationMs !== null) {
      const durationError = validateVideoDuration(durationMs);
      if (durationError) {
        setStatus(null);
        return setError(durationError);
      }
    }
    setStatus("Menyiapkan unggahan...");
    const started = await startVideoUploadAction({ owner, fileName: file.name, contentType: check.contentType, bytes: file.size });
    if (!started.ok) {
      setStatus(null);
      return setError(started.error);
    }
    setStatus("Mengunggah video...");
    setProgress(0);
    try {
      await putWithProgress(started.data.upload.url, started.data.upload.headers, file, setProgress);
    } catch {
      setProgress(null);
      setStatus(null);
      return setError("Gagal mengunggah video. Periksa koneksi lalu coba lagi.");
    }
    setStatus("Menyelesaikan unggahan...");
    const completed = await completeVideoUploadAction(started.data.videoId);
    setProgress(null);
    setStatus(null);
    if (!completed.ok) return setError(completed.error);
    onUploaded(started.data.videoId);
  }

  const busy = progress !== null || status !== null;
  return (
    <div className="flex flex-col gap-2">
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={VIDEO_ACCEPT_ATTRIBUTE}
        className="sr-only"
        data-testid="video-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void handleFile(file);
        }}
      />
      <div>
        <Button type="button" variant="secondary" onClick={() => inputRef.current?.click()} disabled={disabled || busy} loading={busy}>
          {label}
        </Button>
      </div>
      <p className="text-sm text-neutral-600">MP4, MOV, atau WebM. Maksimal 60 detik dan 300 MB. Suara tidak diputar di toko.</p>
      {status && (
        <p role="status" className="text-sm text-neutral-700">
          {status}
          {progress !== null && ` ${Math.round(progress * 100)}%`}
        </p>
      )}
      {progress !== null && (
        <progress className="h-2 w-full max-w-sm" max={1} value={progress} aria-label="Progres unggah video">
          {Math.round(progress * 100)}%
        </progress>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}
    </div>
  );
}

const STATUS_LABEL: Record<AdminVideoRow["status"], string> = {
  uploading: "Mengunggah",
  processing: "Diproses",
  ready: "Siap",
  failed: "Gagal",
};
const STATUS_VARIANT = { uploading: "neutral", processing: "warning", ready: "success", failed: "danger" } as const;

export function VideoStatusBadge({ video }: { video: Pick<AdminVideoRow, "status" | "failureReason"> }) {
  return (
    <span className="flex flex-col gap-1">
      <Badge variant={STATUS_VARIANT[video.status]}>{STATUS_LABEL[video.status]}</Badge>
      {video.status === "failed" && video.failureReason && <span className="text-sm text-danger-700">{video.failureReason}</span>}
      {video.status === "processing" && <span className="text-sm text-neutral-600">Biasanya 1-3 menit. Halaman ini memperbarui sendiri.</span>}
    </span>
  );
}

/** Polls the given videos every 5 s while any of them is still uploading/processing. A fresh server
 * render (`initial` changed after router.refresh()) always wins over earlier poll results, so a
 * saved position, a retried video or a new poster shows at once. */
export function useVideoStatuses(initial: AdminVideoRow[], ids: readonly string[]): Map<string, AdminVideoRow> {
  const initialKey = JSON.stringify(initial);
  const [state, setState] = useState(() => ({ initialKey, rows: new Map(initial.map((row) => [row.id, row])) }));
  // Adjusting state while rendering (React's documented pattern for "reset on prop change").
  if (state.initialKey !== initialKey) setState({ initialKey, rows: new Map(initial.map((row) => [row.id, row])) });
  const rows = state.rows;
  const rowsRef = useRef(rows);
  const idsRef = useRef(ids);
  useEffect(() => {
    rowsRef.current = rows;
    idsRef.current = ids;
  });
  const key = ids.join(",");
  useEffect(() => {
    if (key === "") return;
    let cancelled = false;
    let inFlight = false;
    async function poll() {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await getVideoStatusesAction([...idsRef.current]);
        if (cancelled || !result.ok) return;
        setState((previous) => ({ ...previous, rows: new Map(result.data.map((row) => [row.id, row])) }));
      } catch {
        // Offline or a deploy in between: the next tick tries again.
      } finally {
        inFlight = false;
      }
    }
    const pending = () =>
      idsRef.current.some((id) => {
        const status = rowsRef.current.get(id)?.status;
        return status === undefined || status === "uploading" || status === "processing";
      });
    if (pending()) void poll();
    const timer = window.setInterval(() => {
      if (pending()) void poll();
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [key, initialKey]);
  return rows;
}
