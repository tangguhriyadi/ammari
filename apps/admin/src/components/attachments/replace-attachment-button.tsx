"use client";

import { useId, useRef, useState, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import { Button, Dialog, Label, Textarea, useToast } from "@ammari/ui";
import { ATTACHMENT_LIMITS, attachmentDraftProblems, voidReasonProblem } from "@/lib/attachments/form-rules";
import type { RecordAttachmentView } from "@/lib/attachments/queries";
import { replaceAttachmentAction } from "./actions";
import { ATTACHMENT_FILE_HINT } from "./add-attachment-button";
import { AttachmentDraftList, updateDraft, type AttachmentDraft, type DuplicateLookup } from "./attachment-draft-list";

// "Ganti file" (D-29): a new file, its description (starting from the old one) and an optional reason. The
// old attachment is voided, never deleted: it stays, with its file, under "Riwayat lampiran". Only while
// the record's month is open (the list hides the button otherwise; the action and the database check).

export function ReplaceAttachmentButton({ attachment, findDuplicates }: { attachment: RecordAttachmentView; findDuplicates?: DuplicateLookup }) {
  const router = useRouter();
  const toast = useToast();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<AttachmentDraft[]>([]);
  const [reason, setReason] = useState("");
  const [processing, setProcessing] = useState(false);
  const [pending, setPending] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [descriptionErrors, setDescriptionErrors] = useState<Record<string, string>>({});
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = processing || pending;
  // A second tap before `pending` has rendered must not send a second replace.
  const sending = useRef(false);

  /** The first file picked starts with the old description, to be kept or edited. */
  function changeDrafts(next: SetStateAction<AttachmentDraft[]>) {
    setDrafts((current) => {
      const value = typeof next === "function" ? next(current) : next;
      return value.map((draft) => (current.length === 0 && draft.description === "" ? { ...draft, description: attachment.description } : draft));
    });
    setListError(null);
  }

  async function handleConfirm() {
    if (busy || sending.current) return;
    setError(null);
    const problems = attachmentDraftProblems(drafts);
    setListError(problems?.list ?? null);
    setDescriptionErrors(problems?.descriptions ?? {});
    const reasonProblem = reason.trim() === "" ? null : voidReasonProblem(reason);
    setReasonError(reasonProblem);
    const [draft] = drafts;
    if (problems || reasonProblem || !draft) return;
    const formData = new FormData();
    formData.set("id", attachment.id);
    formData.set("description", draft.description);
    formData.set("reason", reason);
    formData.set("file", draft.file, draft.file.name);
    sending.current = true;
    setPending(true);
    try {
      const result = await replaceAttachmentAction(formData);
      if (!result.ok) {
        if (result.fieldErrors?.description) setDescriptionErrors({ [draft.key]: result.fieldErrors.description });
        else if (result.fieldErrors?.file) setDrafts((current) => updateDraft(current, draft.key, { error: result.fieldErrors?.file ?? null }));
        else if (result.fieldErrors?.reason) setReasonError(result.fieldErrors.reason);
        else setError(result.error);
        return;
      }
      setOpen(false);
      toast.success(`Lampiran ${attachment.number} diganti.`);
      router.refresh();
    } catch {
      setError("Gagal mengganti. Periksa koneksi, muat ulang halaman untuk memastikan file belum diganti, lalu coba lagi.");
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        aria-label={`Ganti file lampiran ${attachment.number}`}
        onClick={() => {
          setDrafts([]);
          setReason("");
          setListError(null);
          setDescriptionErrors({});
          setReasonError(null);
          setError(null);
          setOpen(true);
        }}
      >
        Ganti file
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        title={`Ganti file lampiran ${attachment.number}`}
        description="File lama tidak dihapus: tetap tersimpan di Riwayat lampiran."
        confirmLabel="Simpan file baru"
        onConfirm={() => void handleConfirm()}
        loading={busy}
      >
        <div className="flex flex-col gap-4">
          {open && (
            <AttachmentDraftList
              id={`replace-attachment-${attachment.id}`}
              label="File baru"
              hint={ATTACHMENT_FILE_HINT}
              drafts={drafts}
              onDraftsChange={changeDrafts}
              maxFiles={1}
              findDuplicates={findDuplicates}
              onProcessingChange={setProcessing}
              error={listError}
              descriptionErrors={descriptionErrors}
              onDescriptionEdit={() => setDescriptionErrors({})}
              disabled={pending}
            />
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Alasan (opsional)</Label>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(null);
              }}
              rows={2}
              maxLength={ATTACHMENT_LIMITS.reasonMax}
              disabled={pending}
              error={reasonError ?? undefined}
              aria-describedby={`${reasonId}-hint`}
            />
            <p id={`${reasonId}-hint`} className="text-sm text-neutral-600">
              Kosongkan untuk &quot;Diganti dengan file baru&quot;.
            </p>
          </div>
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
