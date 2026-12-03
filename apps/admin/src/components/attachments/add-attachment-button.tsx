"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Dialog, useToast } from "@ammari/ui";
import type { ActionResult } from "@/lib/action-result";
import { ATTACHMENT_MESSAGES, attachmentDraftProblems } from "@/lib/attachments/form-rules";
import { AttachmentDraftList, updateDraft, type AttachmentDraft, type DuplicateLookup } from "./attachment-draft-list";

// "Tambah lampiran" (docs/plans/books-from-october.md §6.1, B11): one or more files, each with its own
// description, on a saved record, any time (also a voided record or a closed month: attachments change no
// journal). Several files are picked at once (D-29) and saved one request per file, in order; a refusal
// stops there, the saved ones leave the list and the rest stay to retry.

export type AddAttachmentTarget = Record<string, string>;

export const ATTACHMENT_FILE_HINT = "Foto struk/nota atau screenshot (JPG, PNG, WebP), atau PDF. Maksimal 10 MB per file.";

export function AddAttachmentButton({
  addTarget,
  addAction,
  findDuplicates,
  maxFiles = 1,
}: {
  addTarget: AddAttachmentTarget;
  addAction: (formData: FormData) => Promise<ActionResult>;
  findDuplicates?: DuplicateLookup;
  /** How many files may be added now (10 minus the active ones). */
  maxFiles?: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<AttachmentDraft[]>([]);
  const [processing, setProcessing] = useState(false);
  const [pending, setPending] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [descriptionErrors, setDescriptionErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const busy = processing || pending;

  async function handleConfirm() {
    if (busy) return;
    setError(null);
    const problems = attachmentDraftProblems(drafts);
    setListError(problems?.list ?? null);
    setDescriptionErrors(problems?.descriptions ?? {});
    if (problems || drafts.length === 0) return;
    if (drafts.length > maxFiles) {
      setListError(ATTACHMENT_MESSAGES.tooMany);
      return;
    }
    setPending(true);
    let savedCount = 0;
    try {
      for (const draft of drafts) {
        const formData = new FormData();
        for (const [name, value] of Object.entries(addTarget)) formData.set(name, value);
        formData.set("description", draft.description);
        formData.set("file", draft.file, draft.file.name);
        const result = await addAction(formData);
        if (!result.ok) {
          if (result.fieldErrors?.description) setDescriptionErrors({ [draft.key]: result.fieldErrors.description });
          else if (result.fieldErrors?.file) setDrafts((current) => updateDraft(current, draft.key, { error: result.fieldErrors?.file ?? null }));
          else setError(result.error);
          return;
        }
        savedCount += 1;
        // Saved: off the list, so a retry never sends it twice.
        setDrafts((current) => current.filter((item) => item.key !== draft.key));
      }
      setOpen(false);
      toast.success(savedCount > 1 ? `${savedCount} lampiran ditambahkan.` : "Lampiran ditambahkan.");
    } catch {
      // The server may have saved it before the connection dropped: say so, or a retry doubles it.
      setError("Gagal mengunggah. Periksa koneksi, muat ulang halaman untuk memastikan lampiran belum tersimpan, lalu coba lagi.");
    } finally {
      setPending(false);
      if (savedCount > 0) router.refresh();
    }
  }

  return (
    <>
      <Button
        type="button"
        onClick={() => {
          setDrafts([]);
          setListError(null);
          setDescriptionErrors({});
          setError(null);
          setOpen(true);
        }}
      >
        Tambah lampiran
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        title="Tambah lampiran"
        confirmLabel="Simpan lampiran"
        onConfirm={() => void handleConfirm()}
        loading={busy}
      >
        <div className="flex flex-col gap-4">
          {/* Mounted only while open, so a closed dialog adds no second file input to the page. */}
          {open && (
            <AttachmentDraftList
              id="add-attachment-file"
              label="File"
              hint={ATTACHMENT_FILE_HINT}
              drafts={drafts}
              onDraftsChange={(next) => {
                setDrafts(next);
                setListError(null);
              }}
              maxFiles={Math.max(1, maxFiles)}
              findDuplicates={findDuplicates}
              onProcessingChange={setProcessing}
              error={listError}
              descriptionErrors={descriptionErrors}
              onDescriptionEdit={() => setDescriptionErrors({})}
              disabled={pending}
            />
          )}
          {pending && (
            <p className="text-sm text-neutral-600" aria-live="polite">
              Mengunggah dan menyimpan lampiran...
            </p>
          )}
          {error && (
            <p role="alert" className="text-base text-danger-700">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}
