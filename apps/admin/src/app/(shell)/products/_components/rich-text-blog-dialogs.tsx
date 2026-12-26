"use client";

import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog, Input, Label, Textarea } from "@ammari/ui";
import { isAllowedBlogHref } from "@ammari/content-sanitize/blog-href";
import type { ActionResult } from "@/lib/action-result";
import { CONTENT_MAX_LONG_EDGE, downscaleImageForUpload } from "@/lib/products/client-image-resize";
import { BLOG_IMAGE_ALT_MAX_LENGTH, BLOG_IMAGE_CAPTION_MAX_LENGTH } from "@/lib/content/blog-schemas";
import { clientValidationError } from "@/lib/products/client-image-validation";
import type { BlogImageAttributes } from "./rich-text-blog-extensions";

// The blog editor's link and photo dialogs (docs/plans/blog.md §4.2): in-app dialogs, never
// window.prompt. Portalled to <body>: the editor sits inside the post's <form>, and a native
// <dialog> inside it would let Enter in a dialog field submit (save) the whole post.

function Portal({ children }: { children: React.ReactNode }) {
  return typeof document === "undefined" ? null : createPortal(children, document.body);
}

export const BLOG_LINK_ERROR = "Link harus diawali https://, mailto:, atau / (halaman di toko), tanpa spasi.";

export function LinkDialog({
  open,
  initialHref,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  initialHref: string;
  onOpenChange: (open: boolean) => void;
  /** "" removes the link. */
  onSubmit: (href: string) => void;
}) {
  const [href, setHref] = useState(initialHref);
  const [error, setError] = useState<string | null>(null);
  const hrefId = useId();
  function confirm() {
    const value = href.trim();
    if (value !== "" && !isAllowedBlogHref(value)) {
      setError(BLOG_LINK_ERROR);
      return;
    }
    onSubmit(value);
  }
  return (
    <Portal>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={initialHref ? "Ubah tautan" : "Tambah tautan"}
        description="Kosongkan lalu simpan untuk menghapus tautan."
        confirmLabel="Simpan tautan"
        onConfirm={confirm}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={hrefId}>Alamat tautan</Label>
          <Input
            id={hrefId}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              confirm();
            }}
            value={href}
            placeholder="https://… atau /products/…"
            inputMode="url"
            autoComplete="off"
            onChange={(event) => {
              setHref(event.target.value);
              setError(null);
            }}
            error={error ?? undefined}
          />
        </div>
      </Dialog>
    </Portal>
  );
}

export interface UploadedBodyImage {
  storageKey: string;
  width: number;
  height: number;
  previewUrl: string;
  sizes?: number[];
}

export type BodyImageUpload = (file: File, fileName: string) => Promise<ActionResult<UploadedBodyImage>>;

/** Insert (no `initial`): file, required alt, optional caption; uploads on confirm. Edit (an
 * `initial` image): alt and caption only. */
export function ImageDialog({
  open,
  initial,
  upload,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  initial: BlogImageAttributes | null;
  upload: BodyImageUpload | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (attrs: BlogImageAttributes, previewUrl: string | null) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState(initial?.alt ?? "");
  const [caption, setCaption] = useState(initial?.caption ?? "");
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const idPrefix = useId();
  const fileId = `${idPrefix}-file`;
  const altId = `${idPrefix}-alt`;
  const captionId = `${idPrefix}-caption`;
  const errorId = `${idPrefix}-error`;

  async function confirm() {
    const altText = alt.trim();
    if (initial) {
      if (!altText) return setError("Teks alternatif wajib diisi.");
      onSubmit({ ...initial, alt: altText, caption: caption.trim() }, null);
      return;
    }
    if (!file || !upload) return setError("Pilih foto dulu.");
    if (!altText) return setError("Teks alternatif wajib diisi.");
    const clientError = clientValidationError(file);
    if (clientError) return setError(clientError);
    setError(null);
    setUploading(true);
    try {
      const resized = await downscaleImageForUpload(file, CONTENT_MAX_LONG_EDGE);
      const result = await upload(resized.file, file.name);
      if (!result.ok) return setError(result.error);
      const image = result.data;
      onSubmit(
        { key: image.storageKey, alt: altText, width: image.width, height: image.height, sizes: image.sizes?.join(",") ?? null, caption: caption.trim() },
        image.previewUrl,
      );
    } catch {
      setError("Gagal mengunggah foto. Coba lagi.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <Portal>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={initial ? "Ubah keterangan foto" : "Tambah foto"}
        description={initial ? undefined : "JPEG, PNG, atau WebP, lebar minimal 600 piksel."}
        confirmLabel={initial ? "Simpan" : "Sisipkan foto"}
        onConfirm={() => void confirm()}
        loading={uploading}
      >
        <div className="flex flex-col gap-3">
          {!initial && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fileId} required>
                Foto
              </Label>
              <input
                id={fileId}
                required
                aria-describedby={error ? errorId : undefined}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                data-testid="blog-image-file"
                className="text-sm"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setError(null);
                }}
                disabled={uploading}
              />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={altId} required>
              Teks alternatif (alt)
            </Label>
            <Input
              id={altId}
              required
              aria-invalid={error === "Teks alternatif wajib diisi." || undefined}
              aria-describedby={error ? errorId : undefined}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (!uploading) void confirm();
              }}
              value={alt}
              maxLength={BLOG_IMAGE_ALT_MAX_LENGTH}
              placeholder="Jelaskan foto ini, mis. 'Gamis hitam dengan resleting depan'"
              onChange={(event) => {
                setAlt(event.target.value);
                setError(null);
              }}
              disabled={uploading}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={captionId}>Keterangan (opsional)</Label>
            <Textarea
              id={captionId}
              rows={2}
              value={caption}
              maxLength={BLOG_IMAGE_CAPTION_MAX_LENGTH}
              onChange={(event) => setCaption(event.target.value)}
              disabled={uploading}
            />
          </div>
          {error && (
            <p id={errorId} role="alert" className="text-sm text-danger-700" data-testid="blog-image-error">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </Portal>
  );
}
