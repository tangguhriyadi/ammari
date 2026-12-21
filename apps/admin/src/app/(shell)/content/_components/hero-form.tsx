"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input, Label, Select, Switch, Textarea, useToast } from "@ammari/ui";
import type { PublishableProductOption } from "@/lib/content/homepage";
import { FIRST_SLIDE_TITLE_MESSAGE, HERO_MAX_SLIDES } from "@/lib/content/homepage-schemas";
import { HOMEPAGE_SECTION_LABELS, unpublishedSectionsBannerText } from "@/lib/content/homepage-types";
import type { AdminVideoRow } from "@/lib/videos/queries";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { publishHomepageAction, saveHeroDraftAction } from "../actions";
import { ContentImageField, type ContentImageFieldValue } from "./content-image-field";
import { ProductColorPicker, type ProductColorValue } from "./product-color-picker";
import { UnpublishedChangesBanner } from "./unpublished-changes-banner";
import { useVideoStatuses, VideoStatusBadge, VideoUploadButton } from "../../videos/_components/video-uploader";

const SECTION_LABEL = HOMEPAGE_SECTION_LABELS.hero;

export interface HeroSlideFormValue {
  id: string;
  isActive: boolean;
  mediaKind: "image" | "video" | "none";
  image: ContentImageFieldValue | null;
  videoId: string | null;
  videoAltText: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  ctaLabel: string;
  ctaTargetType: "anchor" | "product" | "path";
  ctaProduct: ProductColorValue | null;
  ctaPath: string;
  textTone: "light" | "dark";
  textColor: "default" | "black" | "white";
  textPosition: "left" | "center" | "right";
}

export interface HeroFormValues {
  isVisible: boolean;
  slides: HeroSlideFormValue[];
}

const TEXT_COLOR_OPTIONS = [
  { value: "default", label: "Bawaan", swatch: "linear-gradient(135deg, #1e1a1a 50%, #ffffff 50%)" },
  { value: "black", label: "Hitam", swatch: "#1A1A1A" },
  { value: "white", label: "Putih", swatch: "#FFFFFF" },
] as const satisfies readonly { value: HeroSlideFormValue["textColor"]; label: string; swatch: string }[];

export function emptyHeroSlide(id: string): HeroSlideFormValue {
  return {
    id,
    isActive: true,
    mediaKind: "image",
    image: null,
    videoId: null,
    videoAltText: "",
    eyebrow: "",
    title: "",
    subtitle: "",
    ctaLabel: "",
    ctaTargetType: "anchor",
    ctaProduct: null,
    ctaPath: "",
    textTone: "dark",
    textColor: "default",
    textPosition: "left",
  };
}

/** Strips client-only `previewUrl`s and flattens the optional mobile crop into
 * contentImageSchema's shape; the server re-validates everything. */
function toContentImagePayload(image: ContentImageFieldValue) {
  return {
    storageKey: image.storageKey,
    altText: image.altText,
    width: image.width,
    height: image.height,
    sizes: image.sizes,
    mobileSizes: image.mobile?.sizes,
    mobileStorageKey: image.mobile?.storageKey ?? null,
    mobileWidth: image.mobile?.width ?? null,
    mobileHeight: image.mobile?.height ?? null,
  };
}

function toSlidePayload(slide: HeroSlideFormValue) {
  const media =
    slide.mediaKind === "image" && slide.image
      ? { kind: "image" as const, image: toContentImagePayload(slide.image) }
      : slide.mediaKind === "video" && slide.videoId
        ? { kind: "video" as const, videoId: slide.videoId, altText: slide.videoAltText }
        : null;
  const ctaTarget =
    slide.ctaLabel.trim() === ""
      ? { type: "anchor" as const }
      : slide.ctaTargetType === "product"
      ? { type: "product" as const, productId: slide.ctaProduct?.productId ?? "", fabricColorId: slide.ctaProduct?.fabricColorId ?? null }
      : slide.ctaTargetType === "path"
        ? { type: "path" as const, path: slide.ctaPath }
        : { type: "anchor" as const };
  return {
    id: slide.id,
    isActive: slide.isActive,
    media,
    eyebrow: slide.eyebrow,
    title: slide.title,
    subtitle: slide.subtitle,
    ctaLabel: slide.ctaLabel,
    ctaTarget,
    textTone: slide.textTone,
    textColor: slide.textColor,
    textPosition: slide.textPosition,
  };
}

/** A slide set to image/video with nothing chosen yet would silently save as a text-only slide. */
function missingMediaMessage(slides: HeroSlideFormValue[]): string | null {
  const index = slides.findIndex(
    (slide) => (slide.mediaKind === "image" && !slide.image) || (slide.mediaKind === "video" && !slide.videoId),
  );
  return index === -1 ? null : `Slide ${index + 1}: pilih ${slides[index]!.mediaKind === "image" ? "gambar" : "video"}, atau pilih "Tanpa media".`;
}

export function HeroForm({
  initialValues,
  initialVideos,
  products,
  initialUnpublishedSectionLabels,
}: {
  initialValues: HeroFormValues;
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
  // The slide the "Slide pertama wajib punya judul." message sits on, until its title is filled.
  const [titleErrorId, setTitleErrorId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [publishPending, startPublishTransition] = useTransition();
  const videoIds = values.slides.flatMap((slide) => (slide.videoId ? [slide.videoId] : []));
  const videoStatuses = useVideoStatuses(initialVideos, videoIds);

  const dirty = JSON.stringify(values) !== JSON.stringify(savedValues);
  useUnsavedChangesGuard(dirty);

  function updateSlide(index: number, patch: Partial<HeroSlideFormValue>) {
    setValues((prev) => ({ ...prev, slides: prev.slides.map((slide, i) => (i === index ? { ...slide, ...patch } : slide)) }));
  }

  /** By id, not index: an upload finishing minutes later must land on its own slide even if slides
   * were moved or removed meanwhile. */
  function updateSlideById(id: string, patch: Partial<HeroSlideFormValue>) {
    setValues((prev) => ({ ...prev, slides: prev.slides.map((slide) => (slide.id === id ? { ...slide, ...patch } : slide)) }));
  }

  function moveSlide(index: number, direction: -1 | 1) {
    setValues((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.slides.length) return prev;
      const slides = [...prev.slides];
      [slides[index], slides[target]] = [slides[target]!, slides[index]!];
      return { ...prev, slides };
    });
  }

  function handleSave() {
    setFormError(null);
    const missing = missingMediaMessage(values.slides);
    if (missing) return setFormError(missing);
    // Same rule as heroContentSchema, checked here so the message sits on the slide itself.
    const needsTitle = [values.slides[0], values.slides.find((slide) => slide.isActive)].find((slide) => slide && slide.title.trim().length === 0);
    if (needsTitle) {
      setTitleErrorId(needsTitle.id);
      return setFormError(FIRST_SLIDE_TITLE_MESSAGE);
    }
    setTitleErrorId(null);
    startTransition(async () => {
      const result = await saveHeroDraftAction({ isVisible: values.isVisible, content: { slides: values.slides.map(toSlidePayload) } });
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
      // Atomic publish — ALL sections are now in sync with their draft, not just this one.
      setUnpublishedSectionLabels([]);
      toast.success("Beranda berhasil diterbitkan");
    });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {unpublishedSectionLabels.length > 0 && (
        <UnpublishedChangesBanner onPublish={handlePublish} pending={publishPending} disabled={dirty} testId="hero-unpublished-banner">
          {unpublishedSectionsBannerText(unpublishedSectionLabels)}
        </UnpublishedChangesBanner>
      )}

      <Switch label="Tayang" checked={values.isVisible} onCheckedChange={(checked) => setValues((prev) => ({ ...prev, isVisible: checked }))} />

      <p className="text-sm text-neutral-600">
        Slide berganti otomatis setiap 6 detik. Teks dan tombol ditampilkan di atas gambar, jadi jangan menaruh tulisan di dalam gambarnya.
      </p>

      <ol className="flex flex-col gap-4">
        {values.slides.map((slide, index) => {
          const prefix = `hero-slide-${slide.id}`;
          const video = slide.videoId ? videoStatuses.get(slide.videoId) : undefined;
          return (
            <li key={slide.id} className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4" data-testid="hero-slide-card" aria-label={`Slide ${index + 1}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-medium text-neutral-900">Slide {index + 1}</h3>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="ghost" onClick={() => moveSlide(index, -1)} disabled={index === 0} aria-label={`Naikkan slide ${index + 1}`}>
                    Naik
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => moveSlide(index, 1)}
                    disabled={index === values.slides.length - 1}
                    aria-label={`Turunkan slide ${index + 1}`}
                  >
                    Turun
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => setValues((prev) => ({ ...prev, slides: prev.slides.filter((_, i) => i !== index) }))}
                    disabled={values.slides.length === 1}
                    aria-label={`Hapus slide ${index + 1}`}
                  >
                    Hapus
                  </Button>
                </div>
              </div>

              <Switch label="Aktif" checked={slide.isActive} onCheckedChange={(checked) => updateSlide(index, { isActive: checked })} />

              <fieldset className="flex flex-col gap-2">
                <legend className="text-base text-neutral-900">Media</legend>
                <div className="flex flex-wrap gap-4">
                  {(
                    [
                      ["image", "Gambar"],
                      ["video", "Video"],
                      ["none", "Tanpa media"],
                    ] as const
                  ).map(([kind, label]) => (
                    <label key={kind} className="flex min-h-11 items-center gap-2 text-base text-neutral-900">
                      <input type="radio" name={`${prefix}-media`} checked={slide.mediaKind === kind} onChange={() => updateSlide(index, { mediaKind: kind })} />
                      {label}
                    </label>
                  ))}
                </div>
                {slide.mediaKind === "image" && (
                  <ContentImageField
                    sectionKey="hero"
                    label="Gambar slide"
                    value={slide.image}
                    onChange={(image) => updateSlide(index, { image })}
                    allowMobileCrop
                    disabled={pending}
                  />
                )}
                {slide.mediaKind === "video" && (
                  <div className="flex flex-col gap-2">
                    {slide.videoId ? (
                      <div className="flex items-start gap-3">
                        {video?.posterUrl && (
                          // eslint-disable-next-line @next/next/no-img-element -- admin preview of a storage URL
                          <img src={video.posterUrl} alt="" className="h-24 w-auto rounded border border-neutral-200 object-cover" />
                        )}
                        <div className="flex flex-col gap-2">
                          {video ? <VideoStatusBadge video={video} /> : <span className="text-sm text-neutral-600">Memuat status...</span>}
                          <div>
                            <Button type="button" variant="ghost" onClick={() => updateSlide(index, { videoId: null })}>
                              Ganti video
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <VideoUploadButton owner={{ kind: "hero" }} onUploaded={(videoId) => updateSlideById(slide.id, { videoId })} disabled={pending} />
                    )}
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${prefix}-video-alt`} required>
                        Deskripsi video
                      </Label>
                      <Input
                        id={`${prefix}-video-alt`}
                        value={slide.videoAltText}
                        onChange={(event) => updateSlide(index, { videoAltText: event.target.value })}
                        placeholder="mis. Model berjalan memakai gamis warna sage"
                        maxLength={200}
                      />
                    </div>
                    <p className="text-sm text-neutral-600">
                      Gambar diam (poster) diambil otomatis dari video. Slide video baru tampil di toko setelah videonya selesai diproses.
                    </p>
                  </div>
                )}
              </fieldset>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-eyebrow`}>Eyebrow</Label>
                <Input id={`${prefix}-eyebrow`} value={slide.eyebrow} onChange={(event) => updateSlide(index, { eyebrow: event.target.value })} placeholder="mis. Koleksi Terbaru" maxLength={60} />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-title`} required={index === 0}>
                  Judul
                </Label>
                <Textarea
                  id={`${prefix}-title`}
                  value={slide.title}
                  onChange={(event) => updateSlide(index, { title: event.target.value })}
                  placeholder={"Gamis Syar'i\nuntuk Setiap Momen"}
                  rows={2}
                  maxLength={120}
                  required={index === 0}
                  aria-invalid={(titleErrorId === slide.id && slide.title.trim().length === 0) || undefined}
                  aria-describedby={(titleErrorId === slide.id && slide.title.trim().length === 0) ? `${prefix}-title-error` : undefined}
                />
                <p className="text-sm text-neutral-600">
                  {index === 0 ? "Tekan Enter untuk baris baru." : "Boleh dikosongkan. Tekan Enter untuk baris baru."}
                </p>
                {(titleErrorId === slide.id && slide.title.trim().length === 0) && (
                  <p id={`${prefix}-title-error`} role="alert" className="text-sm text-red-700">
                    {FIRST_SLIDE_TITLE_MESSAGE}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-subtitle`}>Subjudul</Label>
                <Input id={`${prefix}-subtitle`} value={slide.subtitle} onChange={(event) => updateSlide(index, { subtitle: event.target.value })} maxLength={200} />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${prefix}-tone`}>Kontras teks</Label>
                  <Select id={`${prefix}-tone`} value={slide.textTone} onChange={(event) => updateSlide(index, { textTone: event.target.value as HeroSlideFormValue["textTone"] })}>
                    <option value="dark">Gelap (untuk gambar terang)</option>
                    <option value="light">Terang (untuk gambar gelap)</option>
                  </Select>
                </div>
                <div className="flex flex-col gap-1.5" role="radiogroup" aria-labelledby={`${prefix}-color-label`}>
                  <Label id={`${prefix}-color-label`}>Warna teks (eyebrow &amp; headline)</Label>
                  <div className="inline-flex w-fit overflow-hidden border border-neutral-300">
                    {TEXT_COLOR_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={slide.textColor === option.value}
                        onClick={() => updateSlide(index, { textColor: option.value })}
                        className={`flex min-h-11 items-center gap-2 px-3 text-sm ${slide.textColor === option.value ? "bg-neutral-900 text-white" : "bg-white text-neutral-900"}`}
                      >
                        <span aria-hidden="true" className="size-3.5 border border-neutral-400" style={{ background: option.swatch }} />
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${prefix}-position`}>Posisi teks</Label>
                  <Select
                    id={`${prefix}-position`}
                    value={slide.textPosition}
                    onChange={(event) => updateSlide(index, { textPosition: event.target.value as HeroSlideFormValue["textPosition"] })}
                  >
                    <option value="left">Kiri</option>
                    <option value="center">Tengah</option>
                    <option value="right">Kanan</option>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-cta-label`}>Label tombol</Label>
                <Input
                  id={`${prefix}-cta-label`}
                  value={slide.ctaLabel}
                  onChange={(event) => updateSlide(index, { ctaLabel: event.target.value })}
                  placeholder="mis. Belanja Sekarang (kosongkan jika tanpa tombol)"
                  maxLength={40}
                />
              </div>

              {slide.ctaLabel.trim() !== "" && (
                <fieldset className="flex flex-col gap-2">
                  <legend className="text-base text-neutral-900">Tujuan tombol</legend>
                  {(
                    [
                      ["anchor", "Daftar produk di halaman utama"],
                      ["product", "Produk tertentu"],
                      ["path", "Halaman lain di situs"],
                    ] as const
                  ).map(([type, label]) => (
                    <label key={type} className="flex min-h-11 items-center gap-2 text-base text-neutral-900">
                      <input type="radio" name={`${prefix}-cta-target`} checked={slide.ctaTargetType === type} onChange={() => updateSlide(index, { ctaTargetType: type })} />
                      {label}
                    </label>
                  ))}
                  {slide.ctaTargetType === "product" && (
                    <ProductColorPicker idPrefix={`${prefix}-cta`} products={products} value={slide.ctaProduct} onChange={(ctaProduct) => updateSlide(index, { ctaProduct })} />
                  )}
                  {slide.ctaTargetType === "path" && (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${prefix}-cta-path`} required>
                        Alamat halaman
                      </Label>
                      <Input id={`${prefix}-cta-path`} value={slide.ctaPath} onChange={(event) => updateSlide(index, { ctaPath: event.target.value })} placeholder="/products/cyra" maxLength={200} />
                    </div>
                  )}
                </fieldset>
              )}
            </li>
          );
        })}
      </ol>

      <div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setValues((prev) => ({ ...prev, slides: [...prev.slides, emptyHeroSlide(crypto.randomUUID())] }))}
          disabled={values.slides.length >= HERO_MAX_SLIDES}
        >
          Tambah slide
        </Button>
        <p className="mt-1 text-sm text-neutral-600">Maksimal {HERO_MAX_SLIDES} slide.</p>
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
