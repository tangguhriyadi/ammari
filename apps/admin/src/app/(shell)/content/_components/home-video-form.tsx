"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input, Label, Select, Switch, Textarea, useToast } from "@ammari/ui";
import type { PublishableProductOption } from "@/lib/content/homepage";
import { HOME_VIDEO_MAX_VIDEOS } from "@/lib/content/homepage-schemas";
import { HOMEPAGE_SECTION_LABELS, unpublishedSectionsBannerText } from "@/lib/content/homepage-types";
import type { AdminVideoRow } from "@/lib/videos/queries";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { publishHomepageAction, saveHomeVideoDraftAction } from "../actions";
import { UnpublishedChangesBanner } from "./unpublished-changes-banner";
import { useVideoStatuses, VideoStatusBadge, VideoUploadButton } from "../../videos/_components/video-uploader";
import { PosterReplaceButton } from "../../videos/_components/poster-replace-button";

// Konten > Beranda > Video (docs/plans/hero-carousel-and-product-video.md §14): 1-3 short clips
// shown right after the product grid, each with a required description and an optional product
// link. Same draft + "Terbitkan" flow as the other homepage sections.

const SECTION_LABEL = HOMEPAGE_SECTION_LABELS.video;

export interface HomeVideoItemFormValue {
  /** Client-side identity (React key, upload target); not stored. */
  key: string;
  videoId: string | null;
  description: string;
  linkedProductId: string | null;
}

export interface HomeVideoFormValues {
  isVisible: boolean;
  title: string;
  subtitle: string;
  videos: HomeVideoItemFormValue[];
}

export function emptyHomeVideoItem(key: string): HomeVideoItemFormValue {
  return { key, videoId: null, description: "", linkedProductId: null };
}

export function HomeVideoForm({
  initialValues,
  initialVideos,
  products,
  initialUnpublishedSectionLabels,
}: {
  initialValues: HomeVideoFormValues;
  initialVideos: AdminVideoRow[];
  products: PublishableProductOption[];
  initialUnpublishedSectionLabels: string[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [values, setValues] = useState(initialValues);
  const [savedValues, setSavedValues] = useState(initialValues);
  const [unpublishedSectionLabels, setUnpublishedSectionLabels] = useState(initialUnpublishedSectionLabels);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [publishPending, startPublishTransition] = useTransition();
  const videoIds = values.videos.flatMap((item) => (item.videoId ? [item.videoId] : []));
  const videoStatuses = useVideoStatuses(initialVideos, videoIds);

  const dirty = JSON.stringify(values) !== JSON.stringify(savedValues);
  useUnsavedChangesGuard(dirty);

  function updateItem(index: number, patch: Partial<HomeVideoItemFormValue>) {
    setValues((prev) => ({ ...prev, videos: prev.videos.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  }

  /** By key, not index: an upload finishing later must land on its own card even if cards moved. */
  function updateItemByKey(key: string, patch: Partial<HomeVideoItemFormValue>) {
    setValues((prev) => ({ ...prev, videos: prev.videos.map((item) => (item.key === key ? { ...item, ...patch } : item)) }));
  }

  function moveItem(index: number, direction: -1 | 1) {
    setValues((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.videos.length) return prev;
      const videos = [...prev.videos];
      [videos[index], videos[target]] = [videos[target]!, videos[index]!];
      return { ...prev, videos };
    });
  }

  function handleSave() {
    setFormError(null);
    const missing = values.videos.findIndex((item) => !item.videoId);
    if (missing !== -1) return setFormError(`Video ${missing + 1}: unggah videonya dulu, atau hapus kartunya.`);
    startTransition(async () => {
      const result = await saveHomeVideoDraftAction({
        isVisible: values.isVisible,
        content: {
          title: values.title,
          subtitle: values.subtitle,
          videos: values.videos.map((item) => ({ videoId: item.videoId!, description: item.description, linkedProductId: item.linkedProductId })),
        },
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setSavedValues(values);
      setUnpublishedSectionLabels((prev) => (prev.includes(SECTION_LABEL) ? prev : [...prev, SECTION_LABEL]));
      toast.success("Perubahan berhasil disimpan");
      router.refresh();
    });
  }

  function handlePublish() {
    setFormError(null);
    startPublishTransition(async () => {
      const result = await publishHomepageAction();
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setUnpublishedSectionLabels([]);
      toast.success("Beranda berhasil diterbitkan");
    });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {unpublishedSectionLabels.length > 0 && (
        <UnpublishedChangesBanner onPublish={handlePublish} pending={publishPending} disabled={dirty} testId="home-video-unpublished-banner">
          {unpublishedSectionsBannerText(unpublishedSectionLabels)}
        </UnpublishedChangesBanner>
      )}

      <Switch
        label="Tampilkan di beranda"
        checked={values.isVisible}
        onCheckedChange={(checked) => setValues((prev) => ({ ...prev, isVisible: checked }))}
      />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="home-video-title">Judul</Label>
        <Input
          id="home-video-title"
          value={values.title}
          onChange={(event) => setValues((prev) => ({ ...prev, title: event.target.value }))}
          placeholder="mis. Lihat Jatuhnya Bahan"
          maxLength={100}
        />
        <p className="text-sm text-neutral-600">Boleh dikosongkan.</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="home-video-subtitle">Subjudul</Label>
        <Textarea
          id="home-video-subtitle"
          value={values.subtitle}
          onChange={(event) => setValues((prev) => ({ ...prev, subtitle: event.target.value }))}
          rows={2}
          maxLength={200}
        />
      </div>

      <p className="text-sm text-neutral-600">
        Video diputar tanpa suara dan berulang saat terlihat di layar. Video vertikal (9:16) paling pas, ukuran lain tetap bisa. Beranda baru bisa diterbitkan
        setelah semua video berstatus &quot;Siap&quot;.
      </p>

      <ol className="flex flex-col gap-4">
        {values.videos.map((item, index) => {
          const prefix = `home-video-${item.key}`;
          const video = item.videoId ? videoStatuses.get(item.videoId) : undefined;
          return (
            <li key={item.key} className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4" data-testid="home-video-card" aria-labelledby={`${prefix}-heading`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={`${prefix}-heading`} className="text-base font-medium text-neutral-900">
                  Video {index + 1}
                </h3>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="ghost" onClick={() => moveItem(index, -1)} disabled={index === 0} aria-label={`Naikkan video ${index + 1}`}>
                    Naik
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => moveItem(index, 1)}
                    disabled={index === values.videos.length - 1}
                    aria-label={`Turunkan video ${index + 1}`}
                  >
                    Turun
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => setValues((prev) => ({ ...prev, videos: prev.videos.filter((_, i) => i !== index) }))}
                    disabled={values.videos.length === 1}
                    aria-label={`Hapus video ${index + 1}`}
                  >
                    Hapus
                  </Button>
                </div>
              </div>

              {item.videoId ? (
                <div className="flex items-start gap-3">
                  {video?.posterUrl && (
                    // eslint-disable-next-line @next/next/no-img-element -- admin preview of a storage URL
                    <img src={video.posterUrl} alt="" className="h-28 w-auto rounded border border-neutral-200 object-cover" />
                  )}
                  <div className="flex flex-col gap-2">
                    {video ? <VideoStatusBadge video={video} /> : <span className="text-sm text-neutral-600">Memuat status...</span>}
                    {video?.status === "ready" && <PosterReplaceButton videoId={video.id} disabled={pending} onReplaced={() => router.refresh()} />}
                    <div>
                      <Button type="button" variant="ghost" onClick={() => updateItem(index, { videoId: null })}>
                        Ganti video
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <VideoUploadButton owner={{ kind: "home_video" }} onUploaded={(videoId) => updateItemByKey(item.key, { videoId })} disabled={pending} />
              )}

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-description`} required>
                  Deskripsi video
                </Label>
                <Input
                  id={`${prefix}-description`}
                  value={item.description}
                  onChange={(event) => updateItem(index, { description: event.target.value })}
                  placeholder="mis. Model berputar memakai gamis warna sage"
                  maxLength={200}
                />
                <p className="text-sm text-neutral-600">Dibacakan pembaca layar dan dipakai mesin pencari. Jelaskan isi videonya.</p>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-product`}>Produk terkait</Label>
                <Select
                  id={`${prefix}-product`}
                  value={item.linkedProductId ?? ""}
                  onChange={(event) => updateItem(index, { linkedProductId: event.target.value === "" ? null : event.target.value })}
                >
                  <option value="">Tidak ada</option>
                  {products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name}
                    </option>
                  ))}
                </Select>
                <p className="text-sm text-neutral-600">Jika dipilih, video bisa diketuk untuk membuka halaman produk itu.</p>
              </div>
            </li>
          );
        })}
      </ol>

      <div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setValues((prev) => ({ ...prev, videos: [...prev.videos, emptyHomeVideoItem(crypto.randomUUID())] }))}
          disabled={values.videos.length >= HOME_VIDEO_MAX_VIDEOS}
        >
          Tambah video
        </Button>
        <p className="mt-1 text-sm text-neutral-600">Maksimal {HOME_VIDEO_MAX_VIDEOS} video.</p>
      </div>

      {formError && (
        <p role="alert" className="text-sm text-danger-700">
          {formError}
        </p>
      )}

      <div className="flex justify-end">
        <Button type="button" onClick={handleSave} loading={pending}>
          Simpan
        </Button>
      </div>
    </div>
  );
}
