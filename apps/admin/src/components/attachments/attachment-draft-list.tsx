"use client";

import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { CircleCheck, FileText, Loader2 } from "lucide-react";
import { Button, Input, Label } from "@ammari/ui";
import type { ActionResult } from "@/lib/action-result";
import { ATTACHMENT_LIMITS, ATTACHMENT_MESSAGES, descriptionLength } from "@/lib/attachments/form-rules";
import { PRIVATE_UPLOAD_ACCEPT } from "@/lib/supplier-payments/messages";
import { clientFileError, formatFileSize, preparePrivateFile, type PreparedFile } from "./prepare-upload";

// The multi-attachment uploader (docs/plans/books-from-october.md §7.2, session S8): one row per
// picked file with its thumbnail or PDF icon, size, required description (3-200 characters, with a
// counter) and "Hapus", plus one button to pick more, up to `maxFiles`. Phone first: no `capture`
// attribute, so the phone offers the camera and the gallery. The list is the caller's state; after
// saving starts the caller moves each row through `state` and the rows show their own progress.
// Early feedback only: the server and the database check every rule again.

export type AttachmentDraftState = "ready" | "uploading" | "saved" | "failed";

export interface AttachmentDraft extends PreparedFile {
  key: string;
  description: string;
  /** Records already holding an attachment with the same bytes (advisory). */
  duplicateOf: string[];
  state: AttachmentDraftState;
  /** Why the server refused this file or its upload failed. */
  error: string | null;
}

export type DuplicateLookup = (input: { sha256: string }) => Promise<ActionResult<{ documentNos: string[] }>>;

export function updateDraft(drafts: readonly AttachmentDraft[], key: string, patch: Partial<AttachmentDraft>): AttachmentDraft[] {
  return drafts.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft));
}

/** A local preview. The blob: URL lives exactly as long as the <img>: made when it mounts, revoked
 * by the ref's cleanup. */
function Thumbnail({ file }: { file: File }) {
  const ref = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image) return;
      const url = URL.createObjectURL(file);
      image.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [file],
  );
  // eslint-disable-next-line @next/next/no-img-element -- a local blob: preview of the picked photo
  return <img ref={ref} alt="" className="size-14 shrink-0 rounded object-cover outline-1 -outline-offset-1 outline-black/5" />;
}

// Unique per picked file within this page; crypto.randomUUID is missing on a plain-http LAN address.
let draftSequence = 0;

export function AttachmentDraftList({
  id,
  label,
  hint,
  drafts,
  onDraftsChange,
  maxFiles = ATTACHMENT_LIMITS.max,
  findDuplicates,
  onProcessingChange,
  error,
  descriptionErrors = {},
  onDescriptionEdit,
  onRetry,
  saving = false,
  allowAdd = true,
  disabled = false,
}: {
  id: string;
  label: string;
  hint: string;
  drafts: readonly AttachmentDraft[];
  onDraftsChange: Dispatch<SetStateAction<AttachmentDraft[]>>;
  /** 1 = "pick one file", and picking again replaces it. */
  maxFiles?: number;
  findDuplicates?: DuplicateLookup;
  onProcessingChange?: (processing: boolean) => void;
  /** About the list as a whole, e.g. no file picked. */
  error?: string | null;
  descriptionErrors?: Record<string, string>;
  onDescriptionEdit?: (key: string) => void;
  /** Shows "Coba lagi" on a failed row. */
  onRetry?: (key: string) => void;
  /** The record already exists: rows show their progress and saved ones are fixed. */
  saving?: boolean;
  allowAdd?: boolean;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [processing, setProcessing] = useState(false);
  const [refusals, setRefusals] = useState<string[]>([]);
  const single = maxFiles === 1;
  const full = !single && drafts.length >= maxFiles;

  function lookUpDuplicates(key: string, sha256: string) {
    if (!findDuplicates) return;
    // Advisory only: a lookup failure just means no warning. A removed row takes no answer.
    void findDuplicates({ sha256 })
      .then((result) => {
        if (result.ok) onDraftsChange((current) => updateDraft(current, key, { duplicateOf: result.data.documentNos }));
      })
      .catch(() => undefined);
  }

  /** One at a time: a phone should not decode ten photos at once. */
  async function handleFiles(files: File[]) {
    const room = single ? 1 : maxFiles - drafts.length;
    const refused: string[] = files.length > room && !single ? [ATTACHMENT_MESSAGES.tooMany] : [];
    setRefusals(refused);
    setProcessing(true);
    onProcessingChange?.(true);
    try {
      for (const file of files.slice(0, room)) {
        const refusal = clientFileError(file);
        if (refusal) {
          refused.push(`${file.name}: ${refusal}`);
          setRefusals([...refused]);
          continue;
        }
        const prepared = await preparePrivateFile(file);
        draftSequence += 1;
        const key = `${id}-${draftSequence}`;
        const draft: AttachmentDraft = { ...prepared, key, description: "", duplicateOf: [], state: "ready", error: null };
        // Replacing the only file keeps the description already typed for it.
        onDraftsChange((current) => (single ? [{ ...draft, description: current[0]?.description ?? "" }] : [...current, draft].slice(0, maxFiles)));
        if (prepared.sha256) lookUpDuplicates(key, prepared.sha256);
      }
    } finally {
      setProcessing(false);
      onProcessingChange?.(false);
    }
  }

  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const shownErrors = [...(error ? [error] : []), ...refusals];
  const describedBy = shownErrors.length > 0 ? `${hintId} ${errorId}` : hintId;
  const triggerText = processing ? "Memproses file..." : single ? (drafts.length > 0 ? "Ganti file" : "Ambil foto atau pilih file") : drafts.length > 0 ? "Tambah file" : "Ambil foto atau pilih file";

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id} required>
        {label}
      </Label>
      {drafts.length > 0 && (
        <ol className="flex flex-col gap-2">
          {drafts.map((draft, index) => {
            const number = index + 1;
            const descriptionId = `${draft.key}-description`;
            const counterId = `${draft.key}-counter`;
            const editable = draft.state === "ready" || draft.state === "failed";
            return (
              <li key={draft.key} className="flex flex-col gap-2 rounded-md border border-neutral-200 p-2" data-testid="attachment-draft">
                <div className="flex items-center gap-3">
                  {draft.isPdf ? <FileText className="size-14 shrink-0 p-3 text-neutral-600" aria-hidden="true" /> : <Thumbnail file={draft.file} />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-neutral-900">
                      {number}. {draft.file.name}
                    </p>
                    <p className="text-sm text-neutral-600">{formatFileSize(draft.file.size)}</p>
                  </div>
                  {editable && (
                    <Button
                      type="button"
                      variant="secondary"
                      aria-label={`Hapus lampiran ${number}`}
                      disabled={disabled}
                      onClick={() => {
                        onDraftsChange((current) => current.filter((other) => other.key !== draft.key));
                        // The row (and this button) goes away: keep focus in the form.
                        triggerRef.current?.focus();
                      }}
                    >
                      Hapus
                    </Button>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={descriptionId} required>
                    Keterangan lampiran {number}
                  </Label>
                  <Input
                    id={descriptionId}
                    value={draft.description}
                    maxLength={ATTACHMENT_LIMITS.descriptionMax}
                    placeholder="Mis. struk toko atau screenshot transfer"
                    error={descriptionErrors[draft.key]}
                    aria-describedby={counterId}
                    disabled={disabled || !editable}
                    onChange={(event) => {
                      const description = event.target.value;
                      onDraftsChange((current) => updateDraft(current, draft.key, { description }));
                      onDescriptionEdit?.(draft.key);
                    }}
                  />
                  <p id={counterId} className="text-sm text-neutral-600 tabular-nums">
                    {descriptionLength(draft.description)}/{ATTACHMENT_LIMITS.descriptionMax} karakter, minimal {ATTACHMENT_LIMITS.descriptionMin}
                  </p>
                </div>
                {draft.duplicateOf.length > 0 && draft.state !== "saved" && (
                  <p className="rounded-md bg-warning-50 p-2 text-sm text-warning-700" data-testid="duplicate-proof-warning">
                    Bukti ini sudah dipakai untuk {draft.duplicateOf.join(", ")}. Pastikan ini bukan pembayaran yang sama.
                  </p>
                )}
                {saving && (
                  <p className="flex items-center gap-1.5 text-sm text-neutral-700" aria-live="polite" data-testid="attachment-progress">
                    {draft.state === "uploading" && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                    {draft.state === "saved" && <CircleCheck className="size-4 text-success-700" aria-hidden="true" />}
                    {draft.state === "ready" ? "Menunggu giliran" : draft.state === "uploading" ? "Mengunggah..." : draft.state === "saved" ? "Tersimpan" : "Gagal diunggah"}
                  </p>
                )}
                {draft.error && (
                  <p role="alert" className="text-sm text-danger-700">
                    {draft.error}
                  </p>
                )}
                {onRetry && draft.state === "failed" && (
                  <Button type="button" variant="secondary" aria-label={`Coba lagi lampiran ${number}`} disabled={disabled} onClick={() => onRetry(draft.key)}>
                    Coba lagi
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {allowAdd && (
        <>
          <input
            ref={inputRef}
            id={id}
            type="file"
            multiple={!single}
            accept={PRIVATE_UPLOAD_ACCEPT}
            className="sr-only"
            // The visible button below is the keyboard/touch target; the input stays labelled (and
            // reachable for tests and assistive tech) but out of the tab order, so focus lands once.
            tabIndex={-1}
            aria-describedby={describedBy}
            aria-invalid={shownErrors.length > 0}
            disabled={disabled || processing || full}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (files.length > 0) void handleFiles(files);
            }}
          />
          {/* One trigger for every state, never disabled while processing, so keyboard and
              screen-reader focus stays on it after files are picked. */}
          <Button
            ref={triggerRef}
            type="button"
            variant="secondary"
            disabled={disabled}
            aria-disabled={processing || full || undefined}
            aria-describedby={describedBy}
            onClick={() => {
              if (!processing && !full) inputRef.current?.click();
            }}
          >
            {processing && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            <span aria-live="polite">{triggerText}</span>
          </Button>
          {full && <p className="text-sm text-neutral-600">{ATTACHMENT_MESSAGES.tooMany}</p>}
          <p id={hintId} className="text-sm text-neutral-600">
            {hint}
          </p>
        </>
      )}
      {shownErrors.length > 0 && (
        <div id={errorId} role="alert" className="flex flex-col gap-1 text-sm text-danger-700">
          {shownErrors.map((message, index) => (
            <p key={index}>{message}</p>
          ))}
        </div>
      )}
    </div>
  );
}
