"use client";

import { useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";
import { attachmentDraftProblems, type AttachmentDraftProblems } from "@/lib/attachments/form-rules";
import { updateDraft, type AttachmentDraft } from "./attachment-draft-list";

// Saving a new record with 1-10 attachments (books-from-october.md §6.1; sessions S8, S9), shared by
// the expense, supplier-payment and manual-journal forms. One 10 MB file fits in a request, so the
// form saves the record with attachment #1, then sends each further file on its own, one at a time.
// A file that fails stays in the form with its error and "Coba lagi"; the record already exists with
// the files saved so far.

/** What saving the record with attachment #1 came to. On a refusal the form has already shown its
 * own errors; `fileError` / `descriptionError` belong to the first file's row. */
export type FirstSaveResult<R> = { ok: true; record: R } | { ok: false; fileError?: string | null; descriptionError?: string };

export function useAttachmentUploads<R>({
  addAction,
  targetOf,
  unknownOutcome,
  onFinished,
  onIncomplete,
}: {
  /** The record type's own "add attachment" action, which fixes the type on the server. */
  addAction: (formData: FormData) => Promise<ActionResult>;
  /** The saved record's id field(s) for `addAction`. */
  targetOf: (record: R) => Record<string, string>;
  /** Shown on a row whose upload may or may not have reached the server. */
  unknownOutcome: string;
  /** The saved record is done with: every file is stored, or the user closed the form. */
  onFinished: (record: R) => void;
  /** The record is saved but a later file is not. */
  onIncomplete: (record: R) => void;
}) {
  const [drafts, setDrafts] = useState<AttachmentDraft[]>([]);
  const [problems, setProblems] = useState<AttachmentDraftProblems | null>(null);
  const [processing, setProcessing] = useState(false);
  const [pending, setPending] = useState(false);
  /** Set once the record exists: only the remaining files' progress is left. */
  const [saved, setSaved] = useState<R | null>(null);
  // Refs, because both are read by events that can fire before the next render: a second tap while
  // saving, and a dialog's own close event after finish() has already run.
  const sending = useRef(false);
  const savedRef = useRef<R | null>(null);

  function reset() {
    setDrafts([]);
    setProblems(null);
    setSaved(null);
    savedRef.current = null;
  }

  /** Early feedback on the files (1-10, each described). True when they may be saved. */
  function check(): boolean {
    const found = attachmentDraftProblems(drafts);
    setProblems(found);
    return found === null;
  }

  function finish() {
    const record = savedRef.current;
    if (record === null) return;
    savedRef.current = null;
    onFinished(record);
  }

  /** One further file on the saved record. True when it is stored. */
  async function uploadOne(record: R, draft: AttachmentDraft): Promise<boolean> {
    setDrafts((current) => updateDraft(current, draft.key, { state: "uploading", error: null }));
    const formData = new FormData();
    for (const [name, value] of Object.entries(targetOf(record))) formData.set(name, value);
    formData.set("description", draft.description);
    formData.set("file", draft.file, draft.file.name);
    let failure: string;
    try {
      const result = await addAction(formData);
      if (result.ok) {
        setDrafts((current) => updateDraft(current, draft.key, { state: "saved" }));
        return true;
      }
      failure = result.error;
    } catch {
      // A network drop or a body over the server's limit never reaches runAction.
      failure = unknownOutcome;
    }
    setDrafts((current) => updateDraft(current, draft.key, { state: "failed", error: failure }));
    return false;
  }

  async function retry(key: string) {
    const record = savedRef.current;
    const draft = drafts.find((candidate) => candidate.key === key);
    if (record === null || !draft || sending.current) return;
    const problem = attachmentDraftProblems([draft]);
    if (problem) {
      setProblems(problem);
      return;
    }
    sending.current = true;
    setPending(true);
    const stored = await uploadOne(record, draft);
    sending.current = false;
    setPending(false);
    if (stored && drafts.every((other) => other.key === key || other.state === "saved")) finish();
  }

  /** The record with attachment #1 (`saveFirst`), then the other files. Call after check(). */
  async function save(saveFirst: (first: AttachmentDraft) => Promise<FirstSaveResult<R>>) {
    const [first, ...rest] = drafts;
    if (!first || sending.current) return;
    sending.current = true;
    setPending(true);
    try {
      setDrafts((current) => updateDraft(current, first.key, { state: "uploading", error: null }));
      const result = await saveFirst(first);
      if (!result.ok) {
        // The row goes back to editable, with the file's own refusal if that is what failed.
        setDrafts((current) => updateDraft(current, first.key, { state: "ready", error: result.fileError ?? null }));
        if (result.descriptionError) setProblems({ list: null, descriptions: { [first.key]: result.descriptionError } });
        return;
      }
      const { record } = result;
      savedRef.current = record;
      setSaved(() => record);
      setDrafts((current) => updateDraft(current, first.key, { state: "saved" }));
      let allStored = true;
      for (const draft of rest) allStored = (await uploadOne(record, draft)) && allStored;
      if (allStored) finish();
      else onIncomplete(record);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return {
    drafts,
    setDrafts,
    problems,
    setProblems,
    processing,
    setProcessing,
    pending,
    /** Pending, or a picked photo still being prepared. */
    busy: pending || processing,
    saved,
    allStored: drafts.every((draft) => draft.state === "saved"),
    isSending: () => sending.current,
    hasUnfinishedRecord: () => savedRef.current !== null,
    reset,
    check,
    save,
    retry,
    finish,
  };
}

export type AttachmentUploads = Omit<ReturnType<typeof useAttachmentUploads<never>>, "saved" | "save"> & { saved: unknown };
