"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { Button, Label } from "@ammari/ui";
import { clientFileError, formatFileSize, preparePrivateFile, type PreparedFile } from "@/components/attachments/prepare-upload";
import { PRIVATE_UPLOAD_ACCEPT } from "@/lib/supplier-payments/messages";

// The picker for a private upload: a payment proof or a supplier nota
// (docs/plans/purchase-payments.md §6, §9). Phone first: no `capture` attribute, so the phone
// offers the camera AND the gallery, and the accept list makes iOS hand over a HEIC photo as JPEG.
// The checks and the downscale are components/attachments/prepare-upload.ts.

export interface PreparedUpload extends PreparedFile {
  /** A local blob: URL for the photo thumbnail (null for a PDF); revoked when replaced. */
  previewUrl: string | null;
}

export function PrivateFileField({
  id,
  label,
  hint,
  value,
  onChange,
  onProcessingChange,
  error,
  disabled = false,
}: {
  id: string;
  label: string;
  hint: string;
  value: PreparedUpload | null;
  onChange: (value: PreparedUpload | null) => void;
  onProcessingChange?: (processing: boolean) => void;
  error?: string | null;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [processing, setProcessing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const previewUrl = value?.previewUrl ?? null;

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  async function handleFile(file: File) {
    const refusal = clientFileError(file);
    if (refusal) {
      setLocalError(refusal);
      onChange(null);
      return;
    }
    setLocalError(null);
    setProcessing(true);
    onProcessingChange?.(true);
    try {
      const prepared = await preparePrivateFile(file);
      onChange({ ...prepared, previewUrl: prepared.isPdf ? null : URL.createObjectURL(prepared.file) });
    } finally {
      setProcessing(false);
      onProcessingChange?.(false);
    }
  }

  const shownError = localError ?? error ?? null;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = shownError ? `${hintId} ${errorId}` : hintId;

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} required>
        {label}
      </Label>
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={PRIVATE_UPLOAD_ACCEPT}
        className="sr-only"
        // The visible button below is the keyboard/touch target; the input stays labelled (and
        // reachable for tests and assistive tech) but out of the tab order, so focus lands once.
        tabIndex={-1}
        aria-describedby={describedBy}
        aria-invalid={Boolean(shownError)}
        disabled={disabled || processing}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void handleFile(file);
        }}
      />
      {value && (
        <div className="flex items-center gap-3 rounded-md border border-neutral-200 p-2" data-testid="private-file-selected">
          {previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- a local blob: preview of the picked photo
            <img src={previewUrl} alt="" className="size-14 shrink-0 rounded object-cover outline-1 -outline-offset-1 outline-black/5" />
          ) : (
            <FileText className="size-8 shrink-0 text-neutral-600" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-neutral-900">{value.file.name}</p>
            <p className="text-sm text-neutral-600">{formatFileSize(value.file.size)}</p>
          </div>
        </div>
      )}
      {/* One trigger for every state (pick, processing, replace), never disabled while processing,
          so keyboard and screen-reader focus stays on it after a file is picked. */}
      <Button
        type="button"
        variant="secondary"
        disabled={disabled}
        aria-disabled={processing || undefined}
        aria-describedby={describedBy}
        onClick={() => {
          if (!processing) inputRef.current?.click();
        }}
      >
        {processing && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        <span aria-live="polite">{processing ? "Memproses file..." : value ? `Ganti ${label.toLowerCase()}` : "Ambil foto atau pilih file"}</span>
      </Button>
      <p id={hintId} className="text-sm text-neutral-600">
        {hint}
      </p>
      {shownError && (
        <p id={errorId} role="alert" className="text-sm text-danger-700">
          {shownError}
        </p>
      )}
    </div>
  );
}
