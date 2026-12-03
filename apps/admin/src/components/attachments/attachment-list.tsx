"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Dialog, Input, Label, Textarea, useToast } from "@ammari/ui";
import { formatDateTime } from "@ammari/ui/lib";
import { Sheet } from "@/components/sheet";
import type { ActionResult } from "@/lib/action-result";
import { ATTACHMENT_LIMITS, ATTACHMENT_MESSAGES, attachmentSlotsLeft, descriptionLength, descriptionProblem, voidReasonProblem } from "@/lib/attachments/form-rules";
import type { RecordAttachmentView } from "@/lib/attachments/queries";
import { updateAttachmentDescriptionAction, voidAttachmentAction } from "./actions";
import { AddAttachmentButton, type AddAttachmentTarget } from "./add-attachment-button";
import { ReplaceAttachmentButton } from "./replace-attachment-button";
import type { DuplicateLookup } from "./attachment-draft-list";
import { formatFileSize } from "./prepare-upload";

// "Lampiran (n)" on a record's detail view (docs/plans/books-from-october.md §7.2, B11; session S8; D-29):
// each active attachment with its number, description, file, date and uploader, "Buka" (a new tab,
// through the permission-checked /api/private-files route), and while the record's month is open "Ganti
// file", "Ubah keterangan" and "Hapus" (an in-page sheet asking for the reason). "Hapus" and "Ganti" never
// delete: the old attachment is voided and stays, with its file, under "Riwayat lampiran (n)" with the
// reason, who and when. After the month is closed only "Tambah lampiran" remains. The page has already
// checked the record's keys; every action checks them again, and the month.

const linkClass = "inline-flex min-h-11 items-center text-base font-medium text-brand hover:underline";

function FileLine({ attachment }: { attachment: RecordAttachmentView }) {
  return (
    <>
      <p className="text-sm break-all text-neutral-600">
        {attachment.file.originalFilename} · {attachment.file.contentType === "application/pdf" ? "PDF" : "Foto"} · {formatFileSize(attachment.byteSize)}
      </p>
      <p className="text-sm text-neutral-600">
        Ditambahkan {formatDateTime(attachment.createdAt)}
        {attachment.createdByName ? ` oleh ${attachment.createdByName}` : ""}
      </p>
    </>
  );
}

function OpenLink({ attachment }: { attachment: RecordAttachmentView }) {
  return (
    <a href={`/api/private-files/${attachment.file.id}`} target="_blank" rel="noopener noreferrer" className={linkClass}>
      Buka<span className="sr-only"> lampiran {attachment.number}, di tab baru</span>
    </a>
  );
}

function EditDescriptionButton({ attachment }: { attachment: RecordAttachmentView }) {
  const router = useRouter();
  const toast = useToast();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleConfirm() {
    setError(null);
    const problem = descriptionProblem(description);
    if (problem) {
      setError(problem);
      return;
    }
    startTransition(async () => {
      try {
        const result = await updateAttachmentDescriptionAction({ id: attachment.id, description });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setOpen(false);
        toast.success(`Keterangan lampiran ${attachment.number} tersimpan.`);
        router.refresh();
      } catch {
        setError("Gagal menyimpan. Periksa koneksi lalu coba lagi.");
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        aria-label={`Ubah keterangan lampiran ${attachment.number}`}
        onClick={() => {
          setDescription(attachment.description);
          setError(null);
          setOpen(true);
        }}
      >
        Ubah keterangan
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
        title={`Keterangan lampiran ${attachment.number}`}
        confirmLabel="Simpan"
        onConfirm={handleConfirm}
        loading={pending}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={inputId} required>
            Keterangan
          </Label>
          <Input aria-describedby={`${inputId}-counter`} id={inputId} value={description} maxLength={ATTACHMENT_LIMITS.descriptionMax} onChange={(event) => {
              setDescription(event.target.value);
              setError(null);
            }} error={error ?? undefined} disabled={pending} />
          <p id={`${inputId}-counter`} className="text-sm text-neutral-600 tabular-nums">
            {descriptionLength(description)}/{ATTACHMENT_LIMITS.descriptionMax} karakter, minimal {ATTACHMENT_LIMITS.descriptionMin}
          </p>
        </div>
      </Dialog>
    </>
  );
}

function VoidAttachmentButton({ attachment }: { attachment: RecordAttachmentView }) {
  const router = useRouter();
  const toast = useToast();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // A second tap before `pending` has rendered must not send a second void.
  const saving = useRef(false);

  function handleConfirm() {
    if (saving.current) return;
    setError(null);
    const problem = voidReasonProblem(reason);
    if (problem) {
      setError(problem);
      return;
    }
    saving.current = true;
    startTransition(async () => {
      try {
        const result = await voidAttachmentAction({ id: attachment.id, reason });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setOpen(false);
        toast.success(`Lampiran ${attachment.number} dihapus.`);
        router.refresh();
      } catch {
        setError("Gagal menghapus. Periksa koneksi lalu coba lagi.");
      } finally {
        saving.current = false;
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        aria-label={`Hapus lampiran ${attachment.number}`}
        onClick={() => {
          setReason("");
          setError(null);
          setOpen(true);
        }}
      >
        Hapus
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title={`Hapus lampiran ${attachment.number}?`} locked={pending}>
        <div className="mx-auto flex w-full max-w-md flex-col gap-3">
          <p className="text-base text-neutral-600">
            &quot;{attachment.description}&quot; disembunyikan dari daftar, tetapi filenya tetap tersimpan di Riwayat lampiran bersama alasannya. Tidak bisa diulang.
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId} required>
              Alasan
            </Label>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setError(null);
              }}
              rows={3}
              maxLength={ATTACHMENT_LIMITS.reasonMax}
              disabled={pending}
              error={error ?? undefined}
              aria-describedby={`${reasonId}-hint`}
            />
            <p id={`${reasonId}-hint`} className="text-sm text-neutral-600">
              {ATTACHMENT_LIMITS.reasonMin} sampai {ATTACHMENT_LIMITS.reasonMax} karakter.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
              Kembali
            </Button>
            <Button type="button" variant="danger" loading={pending} onClick={handleConfirm}>
              Hapus lampiran
            </Button>
          </div>
        </div>
      </Sheet>
    </>
  );
}

export function AttachmentList({
  attachments,
  keepOne,
  addTarget,
  addAction,
  findDuplicates,
  canManage = true,
  title = "Lampiran",
  emptyText = "Tanpa lampiran.",
  lockedMonth = null,
}: {
  attachments: RecordAttachmentView[];
  /** A money-out record keeps at least one active attachment; a purchase's notas may go to 0. */
  keepOne: boolean;
  /** The record's own id field(s) for its "Tambah lampiran" action. */
  addTarget: AddAttachmentTarget;
  /** The record's own add action, which fixes the record type and checks its keys. */
  addAction: (formData: FormData) => Promise<ActionResult>;
  findDuplicates?: DuplicateLookup;
  /** False for a viewer without the record's manage keys: "Buka" only (the actions check again). */
  canManage?: boolean;
  /** The section's heading, before the count. */
  title?: string;
  emptyText?: string;
  /** The record's closed month ("Oktober 2026"): only "Tambah lampiran" then (D-29). */
  lockedMonth?: string | null;
}) {
  const headingId = useId();
  const active = attachments.filter((attachment) => attachment.voidedAt === null);
  const voided = attachments.filter((attachment) => attachment.voidedAt !== null);
  const editable = canManage && lockedMonth === null;
  const lastOne = editable && keepOne && active.length === 1;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold text-neutral-900">
          {title} ({active.length})
        </h2>
        {canManage &&
          (attachmentSlotsLeft(active.length) > 0 ? (
            <AddAttachmentButton addTarget={addTarget} addAction={addAction} findDuplicates={findDuplicates} maxFiles={attachmentSlotsLeft(active.length)} />
          ) : (
            <p className="text-sm text-neutral-600">{ATTACHMENT_MESSAGES.tooMany}</p>
          ))}
      </div>
      {canManage && lockedMonth !== null && (
        <p className="text-sm text-neutral-600" data-testid="attachments-locked">
          {lockedMonth} sudah ditutup: lampiran hanya bisa ditambah. Ganti file, ubah keterangan, dan hapus tidak bisa lagi.
        </p>
      )}
      {active.length === 0 && <p className="text-base text-neutral-600">{emptyText}</p>}
      <ul className="flex flex-col gap-3">
        {active.map((attachment) => (
          <li key={attachment.id} data-testid="attachment">
            <Card className="flex flex-col gap-2">
              <p className="text-base font-medium break-words text-neutral-900">
                {attachment.number}. {attachment.description}
              </p>
              <FileLine attachment={attachment} />
              <div className="flex flex-wrap items-center gap-3">
                <OpenLink attachment={attachment} />
                {editable && <ReplaceAttachmentButton attachment={attachment} findDuplicates={findDuplicates} />}
                {editable && <EditDescriptionButton attachment={attachment} />}
                {editable && !lastOne && <VoidAttachmentButton attachment={attachment} />}
              </div>
              {lastOne && <p className="text-sm text-neutral-600">{ATTACHMENT_MESSAGES.lastActive}</p>}
            </Card>
          </li>
        ))}
      </ul>
      {voided.length > 0 && (
        <details className="rounded-md border border-neutral-200 bg-white px-3" data-testid="voided-attachments">
          <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium text-neutral-800">Riwayat lampiran ({voided.length})</summary>
          <ul className="flex flex-col divide-y divide-neutral-200">
            {voided.map((attachment) => (
              <li key={attachment.id} className="flex flex-col gap-1 py-3" data-testid="voided-attachment">
                <p className="text-base break-words text-neutral-500 line-through">
                  {attachment.number}. {attachment.description}
                </p>
                <FileLine attachment={attachment} />
                <p className="text-sm break-words text-neutral-700">
                  Dihapus atau diganti {attachment.voidedAt ? formatDateTime(attachment.voidedAt) : ""}
                  {attachment.voidedByName ? ` oleh ${attachment.voidedByName}` : ""}: {attachment.voidReason}
                </p>
                <OpenLink attachment={attachment} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
