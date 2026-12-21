"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Dialog, Label, Select } from "@ammari/ui";
import type { AdminVideoRow } from "@/lib/videos/queries";
import { MAX_PRODUCT_VIDEOS } from "@/lib/videos/validation";
import { deleteVideoAction, replaceVideoPosterAction, retryVideoAction, setProductVideoPositionAction } from "../../videos/actions";
import { useVideoStatuses, VideoStatusBadge, VideoUploadButton } from "../../videos/_components/video-uploader";

// Produk > Foto: product videos (docs/plans/hero-carousel-and-product-video.md §6). A video sits in
// the gallery among the GENERAL photos: "Posisi" is how many general photos come before it.

function formatDuration(ms: number | null): string {
  if (!ms) return "";
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function ProductVideosSection({ productId, generalPhotoCount, videos }: { productId: string; generalPhotoCount: number; videos: AdminVideoRow[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const posterInputRef = useRef<HTMLInputElement>(null);
  const [posterTargetId, setPosterTargetId] = useState<string | null>(null);
  const statuses = useVideoStatuses(videos, videos.map((video) => video.id));
  const rows = videos.map((video) => statuses.get(video.id) ?? video);
  const activeCount = rows.filter((video) => video.status !== "failed").length;

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) setError(result.error ?? "Gagal menyimpan. Coba lagi.");
      router.refresh();
    });
  }

  return (
    <section className="flex flex-col gap-3" aria-labelledby="product-videos-heading" data-testid="product-videos-section">
      <h3 id="product-videos-heading" className="text-base font-medium text-neutral-900">
        Video (opsional, maksimal {MAX_PRODUCT_VIDEOS})
      </h3>
      <p className="text-sm text-neutral-600">
        Video tampil di galeri produk tanpa suara. Gambar diam (poster) diambil otomatis dari video dan bisa diganti.
      </p>

      {rows.length > 0 && (
        <ul className="flex flex-col gap-3">
          {rows.map((video, index) => (
            <li key={video.id} className="flex flex-wrap items-start gap-4 rounded-lg border border-neutral-200 p-3" data-testid="product-video-row">
              <div className="flex h-28 w-20 shrink-0 items-center justify-center overflow-hidden rounded bg-neutral-100 text-xs text-neutral-500">
                {video.posterUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- admin preview of a storage URL
                  <img src={video.posterUrl} alt={`Poster video ${index + 1}`} className="size-full object-cover" />
                ) : (
                  "Belum ada poster"
                )}
              </div>
              <div className="flex min-w-48 flex-1 flex-col gap-2">
                <div className="flex items-center gap-2 text-sm text-neutral-700">
                  <span>Video {index + 1}</span>
                  {video.durationMs && <span>· {formatDuration(video.durationMs)}</span>}
                </div>
                <VideoStatusBadge video={video} />
                {video.status !== "failed" && (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`video-position-${video.id}`}>Posisi di galeri</Label>
                    <Select
                      id={`video-position-${video.id}`}
                      value={String(Math.min(video.sortOrder, generalPhotoCount))}
                      disabled={pending}
                      onChange={(event) => run(() => setProductVideoPositionAction(video.id, Number(event.target.value)))}
                    >
                      {Array.from({ length: generalPhotoCount + 1 }, (_, position) => (
                        <option key={position} value={position}>
                          {position === 0 ? "Paling depan (sebelum foto umum)" : `Setelah foto umum ke-${position}`}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {video.status === "ready" && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={pending}
                      onClick={() => {
                        setPosterTargetId(video.id);
                        posterInputRef.current?.click();
                      }}
                    >
                      Ganti poster
                    </Button>
                  )}
                  {video.status === "failed" && (
                    <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => retryVideoAction(video.id))}>
                      Coba lagi
                    </Button>
                  )}
                  <Button type="button" variant="danger" disabled={pending} onClick={() => setDeleteId(video.id)}>
                    Hapus
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <input
        ref={posterInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file || !posterTargetId) return;
          const formData = new FormData();
          formData.set("videoId", posterTargetId);
          formData.set("file", file);
          run(() => replaceVideoPosterAction(formData));
        }}
      />

      {activeCount < MAX_PRODUCT_VIDEOS ? (
        <VideoUploadButton owner={{ kind: "product", productId }} onUploaded={() => router.refresh()} disabled={pending} label="Tambah video" />
      ) : (
        <p className="text-sm text-neutral-600">Sudah {MAX_PRODUCT_VIDEOS} video. Hapus salah satu untuk menambah.</p>
      )}

      {error && (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}

      <Dialog
        open={deleteId !== null}
        onOpenChange={(open) => !open && setDeleteId(null)}
        title="Hapus video ini?"
        description="Video akan hilang dari halaman produk. Tindakan ini tidak bisa dibatalkan."
        confirmLabel="Hapus"
        confirmVariant="danger"
        onConfirm={() => {
          const id = deleteId;
          setDeleteId(null);
          if (id) run(() => deleteVideoAction(id));
        }}
      />
    </section>
  );
}
