"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { AccountCombobox } from "@/components/accounting/account-combobox";
import { Button, Dialog, Input, Label, Textarea, useToast } from "@ammari/ui";
import { formatRupiah } from "@ammari/ui/lib";
import { parseRupiah } from "@/lib/products/money";
import { MAX_EDIT_NOTE_LENGTH, type ResolvedTemplate, type ResolvedTemplateOption } from "@/lib/accounting/manual-journal-input";
import type { AttachmentDraft } from "@/components/attachments/attachment-draft-list";
import { RecordAttachmentDrafts, SavedRecordNotice } from "@/components/attachments/record-attachment-drafts";
import { useAttachmentUploads, type FirstSaveResult } from "@/components/attachments/use-attachment-uploads";
import { addJournalAttachmentAction, editManualJournalAction, findJournalAttachmentDuplicatesAction, postManualJournalAction } from "../actions";

// "Catat jurnal manual" (docs/plans/accounting.md §5, Session 4): date, description, two or more
// lines (account, debit OR credit, memo), 1-10 attachments each with a description (S9, saved one
// file per request by useAttachmentUploads), and prefills for the recurring
// entries (top-up Biteship, penarikan saldo, koreksi refund lewat Midtrans...). A template with a
// choice (top-up Biteship's "Dibayar dari", the marketplace withdrawal's balance; books-from-october.md
// §5 step 6) leaves the lines that depend on it blank until an option is picked; an option not yet
// available on the journal's date (Bank Ammari before 9 Oct 2026) is disabled with its reason. The
// totals are shown live; the server validates everything again (lib/accounting/manual-journal-input.ts).

/** "Ubah jurnal" (D-29): the journal being replaced. Its attachments carry over (copied by the server);
 * more are added on the new journal's page afterwards. */
export interface JournalEditTarget {
  entryId: string;
  entryNo: string;
  version: string;
  attachments: { id: string; description: string; originalFilename: string }[];
}

export interface JournalInitialValues {
  entryDate: string;
  description: string;
  lines: { accountCode: string; debit: number; credit: number; memo: string | null }[];
}

export interface AccountChoice {
  code: string;
  name: string;
}


/** The upload's outcome is unknown: the server may have saved the file before the connection dropped. */
const UPLOAD_UNKNOWN = "Koneksi terputus, file ini mungkin sudah tersimpan. Buka jurnalnya (tab baru) dan periksa dulu sebelum menekan Coba lagi.";

interface SavedJournal {
  id: string;
  entryNo: string;
}

interface LineState {
  id: number;
  accountCode: string;
  debit: string;
  credit: string;
  memo: string;
}

const blankLine = (id: number, accountCode = ""): LineState => ({ id, accountCode, debit: "", credit: "", memo: "" });

function amountOf(raw: string): number {
  return raw.trim() === "" ? 0 : (parseRupiah(raw) ?? 0);
}

export function ManualJournalForm({
  accounts,
  templates,
  defaultDate,
  edit,
  initial,
}: {
  accounts: AccountChoice[];
  templates: ResolvedTemplate[];
  defaultDate: string;
  edit?: JournalEditTarget;
  initial?: JournalInitialValues;
}) {
  const router = useRouter();
  const toast = useToast();
  const formId = useId();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [entryDate, setEntryDate] = useState(initial?.entryDate ?? defaultDate);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [note, setNote] = useState("");
  const [editPending, setEditPending] = useState(false);
  // Deterministic ids (0, 1, ...) so the server render and hydration agree; keys only.
  const nextId = useRef(Math.max(2, initial?.lines.length ?? 0));
  // Ids are taken outside any state updater (an updater may run twice in StrictMode).
  const takeIds = (count: number) => Array.from({ length: count }, () => nextId.current++);
  const [lines, setLines] = useState<LineState[]>(() =>
    initial && initial.lines.length > 0
      ? initial.lines.map((line, index) => ({
          id: index,
          accountCode: line.accountCode,
          debit: line.debit > 0 ? String(line.debit) : "",
          credit: line.credit > 0 ? String(line.credit) : "",
          memo: line.memo ?? "",
        }))
      : [blankLine(0), blankLine(1)],
  );
  const [templateHint, setTemplateHint] = useState<string | null>(null);
  // A template replaces the lines and the description: confirmed first when something was typed.
  const [pendingTemplate, setPendingTemplate] = useState<ResolvedTemplate | null>(null);
  // The applied template's choice and the picked option (null = none yet: no silent default).
  // `dependent`: the rows (by id) whose account the choice decides, with their position in the template.
  const [activeChoice, setActiveChoice] = useState<{ template: ResolvedTemplate; value: string | null; dependent: { id: number; index: number }[] } | null>(null);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const uploads = useAttachmentUploads<SavedJournal>({
    addAction: addJournalAttachmentAction,
    targetOf: (record) => ({ entryId: record.id }),
    unknownOutcome: UPLOAD_UNKNOWN,
    // Whatever did not upload can be added from the journal's page.
    onFinished: (record) => {
      toast.success(`Jurnal ${record.entryNo} dicatat`);
      // Not if the user left through the menu or Back while files were uploading.
      if (mounted.current) router.push("/accounting/journal");
    },
    onIncomplete: (record) => toast.error(`Jurnal ${record.entryNo}: ada lampiran yang belum tersimpan.`),
  });
  const { saved } = uploads;
  // The whole form is fixed while saving and once the journal exists.
  const saving = uploads.pending || saved !== null || editPending;

  const debitTotal = lines.reduce((total, line) => total + amountOf(line.debit), 0);
  const creditTotal = lines.reduce((total, line) => total + amountOf(line.credit), 0);
  const balanced = debitTotal === creditTotal && debitTotal > 0;

  const pristine = description.trim() === "" && lines.every((line) => line.accountCode === "" && line.debit.trim() === "" && line.credit.trim() === "" && line.memo.trim() === "");

  function applyTemplate(template: ResolvedTemplate) {
    const options = template.choice?.options ?? [];
    // A line every option agrees on is filled; the others wait for the choice.
    const shape = template.lines ?? options[0]?.lines ?? [];
    const ids = takeIds(shape.length);
    setDescription(template.description);
    setTemplateHint(template.hint);
    const agreed = shape.map((line, index) => options.every((option) => option.lines[index]?.accountCode === line.accountCode));
    setLines(shape.map((line, index) => blankLine(ids[index]!, agreed[index] ? line.accountCode : "")));
    setActiveChoice(template.choice ? { template, value: null, dependent: shape.flatMap((_, index) => (agreed[index] ? [] : [{ id: ids[index]!, index }])) } : null);
    setChoiceError(null);
    setFieldErrors({});
    setError(null);
    setPendingTemplate(null);
  }

  /** Fills the rows the choice decides (found by id, so rows added or removed since stay untouched). */
  function chooseOption(option: ResolvedTemplateOption | null) {
    const dependent = activeChoice?.dependent ?? [];
    setLines((previous) =>
      previous.map((line) => {
        const slot = dependent.find((entry) => entry.id === line.id);
        if (!slot) return line;
        return { ...line, accountCode: option ? (option.lines[slot.index]?.accountCode ?? "") : "" };
      }),
    );
    setActiveChoice((current) => (current ? { ...current, value: option?.value ?? null } : current));
    setChoiceError(null);
    setFieldErrors({});
  }

  /** A new date may make the picked option unavailable (Bank Ammari before 9 Oct 2026): it is then
   * un-picked and its accounts cleared, never kept out of sight. */
  function changeDate(next: string) {
    setEntryDate(next);
    const picked = activeChoice?.template.choice?.options.find((option) => option.value === activeChoice.value);
    if (picked && picked.availableFrom !== null && next !== "" && next < picked.availableFrom) chooseOption(null);
  }

  const optionUnavailable = (option: ResolvedTemplateOption) => option.availableFrom !== null && entryDate !== "" && entryDate < option.availableFrom;

  function chooseTemplate(template: ResolvedTemplate) {
    if (pristine) applyTemplate(template);
    else setPendingTemplate(template);
  }

  function update(id: number, patch: Partial<LineState>) {
    setLines((previous) => previous.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  }

  // Row errors are keyed by position: adding or removing a row clears them, or they would land on
  // the wrong row.
  function addLine() {
    const [id] = takeIds(1);
    setLines((previous) => [...previous, blankLine(id!)]);
    setFieldErrors({});
  }

  function removeLine(id: number) {
    setLines((previous) => previous.filter((item) => item.id !== id));
    setFieldErrors({});
  }

  /** The journal with its attachment #1; a refusal is shown in the form. */
  async function saveRecord(formData: FormData, first: AttachmentDraft): Promise<FirstSaveResult<SavedJournal>> {
    formData.set("attachmentDescription", first.description);
    formData.set("attachment", first.file, first.file.name);
    try {
      const result = await postManualJournalAction(formData);
      if (result.ok) return { ok: true, record: { id: result.data.entryId, entryNo: result.data.entryNo } };
      const { attachment, attachmentDescription, ...errors } = result.fieldErrors ?? {};
      if (!attachment && !attachmentDescription) {
        setError(result.error);
        setFieldErrors(errors);
      }
      return { ok: false, fileError: attachment, descriptionError: attachmentDescription };
    } catch {
      // The server may have saved it before the connection dropped.
      setError("Gagal menyimpan jurnal. Periksa koneksi, pastikan jurnal ini belum ada di Jurnal Umum, lalu coba lagi.");
      return { ok: false };
    }
  }

  async function submitEdit(target: JournalEditTarget) {
    const formData = new FormData();
    formData.set("entryId", target.entryId);
    formData.set("version", target.version);
    formData.set("entryDate", entryDate);
    formData.set("description", description);
    formData.set("note", note);
    formData.set("lines", JSON.stringify(lines.map(({ accountCode, debit, credit, memo }) => ({ accountCode, debit, credit, memo }))));
    setEditPending(true);
    try {
      const result = await editManualJournalAction(formData);
      if (!result.ok) {
        setError(result.error);
        setFieldErrors(result.fieldErrors ?? {});
        if (mounted.current) setEditPending(false);
        return;
      }
      // Stays pending (form fixed) until the navigation lands: a second click would only send a stale version.
      toast.success(`${target.entryNo} diubah menjadi ${result.data.entryNo}`);
      if (mounted.current) router.push(`/accounting/journal/${result.data.entryId}`);
    } catch {
      // The server may have saved it before the connection dropped.
      setError(`Gagal menyimpan perubahan. Periksa koneksi, buka ${target.entryNo} untuk melihat apakah sudah diubah, lalu coba lagi.`);
      if (mounted.current) setEditPending(false);
    }
  }

  function handleSubmit() {
    if (edit) {
      if (editPending) return;
      setError(null);
      setFieldErrors({});
      void submitEdit(edit);
      return;
    }
    if (saving || uploads.processing || uploads.isSending()) return;
    if (activeChoice && activeChoice.value === null && activeChoice.dependent.length > 0) {
      setChoiceError(`Pilih ${activeChoice.template.choice?.label ?? "pilihan"} dulu.`);
      return;
    }
    setError(null);
    setFieldErrors({});
    if (!uploads.check()) return;
    const formData = new FormData();
    formData.set("entryDate", entryDate);
    formData.set("description", description);
    formData.set("lines", JSON.stringify(lines.map(({ accountCode, debit, credit, memo }) => ({ accountCode, debit, credit, memo }))));
    void uploads.save((first) => saveRecord(formData, first));
  }

  return (
    <form
      className="flex flex-col gap-5"
      aria-label="Jurnal manual"
      onSubmit={(event) => {
        event.preventDefault();
        handleSubmit();
      }}
    >
      {!edit && templates.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="Contoh jurnal">
          <p className="text-sm font-medium text-neutral-700">Isi cepat</p>
          <div className="flex flex-wrap gap-2">
            {templates.map((template) => (
              <Button key={template.key} type="button" variant="secondary" onClick={() => chooseTemplate(template)} disabled={saving}>
                {template.label}
              </Button>
            ))}
          </div>
          {templateHint && <p className="text-sm text-neutral-600">{templateHint}</p>}
          {activeChoice?.template.choice && (
            <fieldset className="flex flex-col gap-1" disabled={saving} data-testid="template-choice">
              <legend className="text-sm font-medium text-neutral-900">
                {activeChoice.template.choice.label}
                <span aria-hidden="true" className="ml-0.5 text-danger-700">
                  *
                </span>
              </legend>
              {activeChoice.template.choice.options.map((option) => {
                const unavailable = optionUnavailable(option);
                const hintId = `${formId}-choice-${option.value}-hint`;
                return (
                  <div key={option.value} className="flex flex-col">
                    <label className={`flex min-h-11 items-center gap-3 text-base ${unavailable ? "text-neutral-500" : "text-neutral-900"}`}>
                      <input
                        type="radio"
                        name={`${formId}-template-choice`}
                        value={option.value}
                        checked={!unavailable && activeChoice.value === option.value}
                        onChange={() => chooseOption(option)}
                        disabled={unavailable}
                        required
                        aria-describedby={unavailable && option.unavailableHint ? hintId : undefined}
                        className="size-5 shrink-0 accent-brand"
                      />
                      <span>{option.label}</span>
                    </label>
                    {unavailable && option.unavailableHint && (
                      <p id={hintId} className="text-sm text-neutral-600">
                        {option.unavailableHint}
                      </p>
                    )}
                  </div>
                );
              })}
              {choiceError && (
                <p role="alert" className="text-sm text-danger-700">
                  {choiceError}
                </p>
              )}
            </fieldset>
          )}
        </section>
      )}

      <div className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${formId}-date`} required>
            Tanggal
          </Label>
          <Input id={`${formId}-date`} type="date" value={entryDate} onChange={(event) => changeDate(event.target.value)} error={fieldErrors.entryDate} required disabled={saving} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${formId}-description`} required>
            Keterangan
          </Label>
          <Textarea id={`${formId}-description`} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} rows={2} error={fieldErrors.description} required disabled={saving} />
        </div>
      </div>

      <section className="flex flex-col gap-3" aria-label="Baris jurnal">
        <div className="hidden grid-cols-[minmax(0,2fr)_10rem_10rem_minmax(0,1.5fr)_auto] gap-3 px-1 text-sm font-medium text-neutral-600 md:grid">
          <span>Akun</span>
          <span>Debit (Rp)</span>
          <span>Kredit (Rp)</span>
          <span>Catatan baris</span>
          <span className="sr-only">Hapus</span>
        </div>
        <ol className="flex flex-col gap-3">
          {lines.map((line, index) => {
            const errorOf = (field: string) => fieldErrors[`lines.${index}.${field}`];
            // The server reports an amount problem on ".debit"; show it under the side in use.
            const amountError = errorOf("debit");
            const creditInUse = line.credit.trim() !== "" && line.debit.trim() === "";
            return (
              <li
                key={line.id}
                data-testid="journal-line"
                className="grid grid-cols-2 gap-3 rounded-lg border border-neutral-200 p-3 md:grid-cols-[minmax(0,2fr)_10rem_10rem_minmax(0,1.5fr)_auto] md:items-start md:border-0 md:p-0"
              >
                <div className="col-span-2 flex flex-col gap-1.5 md:col-span-1">
                  <Label htmlFor={`${formId}-account-${index}`} className="md:sr-only">
                    Akun baris {index + 1}
                  </Label>
                  <AccountCombobox
                    id={`${formId}-account-${index}`}
                    accounts={accounts}
                    emptyLabel="Pilih akun"
                    value={line.accountCode}
                    onValueChange={(accountCode) => update(line.id, { accountCode })}
                    error={errorOf("accountCode")}
                    disabled={saving}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${formId}-debit-${index}`} className="md:sr-only">
                    Debit baris {index + 1}
                  </Label>
                  <Input
                    id={`${formId}-debit-${index}`}
                    inputMode="numeric"
                    value={line.debit}
                    onChange={(event) => update(line.id, { debit: event.target.value, credit: event.target.value.trim() !== "" ? "" : line.credit })}
                    error={creditInUse ? undefined : amountError}
                    disabled={saving}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${formId}-credit-${index}`} className="md:sr-only">
                    Kredit baris {index + 1}
                  </Label>
                  <Input
                    id={`${formId}-credit-${index}`}
                    inputMode="numeric"
                    value={line.credit}
                    onChange={(event) => update(line.id, { credit: event.target.value, debit: event.target.value.trim() !== "" ? "" : line.debit })}
                    error={creditInUse ? amountError : undefined}
                    disabled={saving}
                  />
                </div>
                <div className="col-span-2 flex flex-col gap-1.5 md:col-span-1">
                  <Label htmlFor={`${formId}-memo-${index}`} className="md:sr-only">
                    Catatan baris {index + 1}
                  </Label>
                  <Input id={`${formId}-memo-${index}`} value={line.memo} onChange={(event) => update(line.id, { memo: event.target.value })} maxLength={500} error={errorOf("memo")} disabled={saving} />
                </div>
                <div className="col-span-2 flex justify-end md:col-span-1">
                  <Button type="button" variant="secondary" onClick={() => removeLine(line.id)} disabled={saving || lines.length <= 2} aria-label={`Hapus baris ${index + 1}`}>
                    Hapus
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="secondary" onClick={addLine} disabled={saving || lines.length >= 40}>
            Tambah baris
          </Button>
          <p className="text-base tabular-nums" data-testid="journal-totals" aria-live="polite">
            Debit {formatRupiah(debitTotal)} · Kredit {formatRupiah(creditTotal)}{" "}
            <span className={balanced ? "font-medium text-success-700" : "font-medium text-danger-700"}>{balanced ? "Seimbang" : "Belum seimbang"}</span>
          </p>
        </div>
        {fieldErrors.lines && (
          <p role="alert" className="text-sm text-danger-700">
            {fieldErrors.lines}
          </p>
        )}
      </section>

      {edit ? (
        <section className="flex max-w-xl flex-col gap-3" aria-label="Lampiran dan catatan perubahan">
          <div className="flex flex-col gap-1">
            <h2 className="text-base font-semibold text-neutral-900">Lampiran ({edit.attachments.length})</h2>
            <p className="text-sm text-neutral-600">File yang sama dibawa ke jurnal baru, tanpa unggah ulang. Tambah atau ganti lampiran di halaman jurnal baru.</p>
            <ul className="flex flex-col gap-1" data-testid="carried-attachments">
              {edit.attachments.map((attachment, index) => (
                <li key={attachment.id} className="text-base break-words text-neutral-900">
                  {index + 1}. {attachment.description} <span className="text-sm text-neutral-600">({attachment.originalFilename})</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${formId}-note`}>Catatan perubahan (opsional)</Label>
            <Textarea
              id={`${formId}-note`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={MAX_EDIT_NOTE_LENGTH}
              rows={2}
              error={fieldErrors.note}
              disabled={saving}
              aria-describedby={`${formId}-note-hint`}
            />
            <p id={`${formId}-note-hint`} className="text-sm text-neutral-600">
              {edit.entryNo} dibalik otomatis dengan alasan &quot;Diubah menjadi JU-…&quot;; catatan ini ditambahkan ke alasan itu.
            </p>
          </div>
        </section>
      ) : (
      <div className="flex max-w-xl flex-col gap-3">
        <RecordAttachmentDrafts id={`${formId}-attachments`} uploads={uploads} findDuplicates={findJournalAttachmentDuplicatesAction} />
        {saved && (
          <SavedRecordNotice
            uploads={uploads}
            subject={`Jurnal ${saved.entryNo}`}
            pageName="halaman jurnal ini"
            doNotRepeat="Jangan catat jurnalnya lagi."
            closeLabel="Selesai"
            href={`/accounting/journal/${saved.id}`}
            linkLabel={`Buka ${saved.entryNo}`}
            testId="journal-saved"
          />
        )}
      </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}
      <Dialog
        open={pendingTemplate !== null}
        onOpenChange={(next) => {
          if (!next) setPendingTemplate(null);
        }}
        title={`Pakai isi cepat "${pendingTemplate?.label ?? ""}"?`}
        description="Keterangan dan baris yang sudah diisi akan diganti."
        confirmLabel="Ganti isinya"
        onConfirm={() => pendingTemplate && applyTemplate(pendingTemplate)}
      />
      <div className="flex flex-wrap items-center gap-3">
        {edit ? (
          <Button type="submit" loading={editPending}>
            Simpan perubahan
          </Button>
        ) : saved ? (
          !uploads.pending && (
            <Button type="button" onClick={uploads.finish}>
              Selesai
            </Button>
          )
        ) : (
          <Button type="submit" loading={uploads.busy}>
            Simpan jurnal
          </Button>
        )}
        {/* Hidden while uploading: leaving would drop the remaining files. */}
        {!uploads.pending && !editPending && (
          <Link href={edit ? `/accounting/journal/${edit.entryId}` : "/accounting/journal"} className="text-base font-medium text-brand hover:underline">
            {edit ? `Batal, kembali ke ${edit.entryNo}` : "Kembali ke Jurnal Umum"}
          </Link>
        )}
      </div>
    </form>
  );
}
