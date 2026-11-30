"use client";

import Link from "next/link";
import { ATTACHMENT_FILE_HINT } from "./add-attachment-button";
import { AttachmentDraftList, type DuplicateLookup } from "./attachment-draft-list";
import type { AttachmentUploads } from "./use-attachment-uploads";

// The attachment part of a "new record" form (books-from-october.md §6.1, §7.2): the uploader wired
// to useAttachmentUploads, and the notice shown once the record exists.

export function RecordAttachmentDrafts({ id, uploads, findDuplicates }: { id: string; uploads: AttachmentUploads; findDuplicates?: DuplicateLookup }) {
  const saved = uploads.saved !== null;
  return (
    <AttachmentDraftList
      id={id}
      label="Lampiran"
      hint={`1 sampai 10 file, masing-masing dengan keterangan. ${ATTACHMENT_FILE_HINT}`}
      drafts={uploads.drafts}
      onDraftsChange={(next) => {
        uploads.setDrafts(next);
        uploads.setProblems((current) => (current?.list ? { ...current, list: null } : current));
      }}
      findDuplicates={findDuplicates}
      onProcessingChange={uploads.setProcessing}
      error={uploads.problems?.list}
      descriptionErrors={uploads.problems?.descriptions}
      onDescriptionEdit={(key) =>
        uploads.setProblems((current) => {
          if (!current?.descriptions[key]) return current;
          const descriptions = { ...current.descriptions };
          delete descriptions[key];
          return { ...current, descriptions };
        })
      }
      onRetry={saved ? (key) => void uploads.retry(key) : undefined}
      saving={uploads.pending || saved}
      allowAdd={!saved}
      disabled={uploads.pending}
    />
  );
}

export function SavedRecordNotice({
  uploads,
  subject,
  pageName,
  doNotRepeat,
  closeLabel,
  href,
  linkLabel,
  testId,
}: {
  uploads: Pick<AttachmentUploads, "pending" | "allStored">;
  /** "Biaya BYA-...", "Pembayaran BYR-...", "Jurnal JU-...". */
  subject: string;
  /** Where files can be added later, e.g. "halaman biaya ini". */
  pageName: string;
  doNotRepeat: string;
  /** The button that ends the form once the record exists. */
  closeLabel: string;
  href: string;
  linkLabel: string;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <p role="status" className="text-base text-neutral-900">
        {uploads.pending
          ? `${subject} sudah disimpan. Mengunggah lampiran lainnya, jangan tutup halaman ini.`
          : uploads.allStored
            ? `${subject} sudah disimpan. Tekan ${closeLabel}.`
            : `${subject} sudah disimpan, tetapi ada lampiran yang belum tersimpan. Tekan Coba lagi, atau tambahkan nanti dari ${pageName}. ${doNotRepeat}`}
      </p>
      {/* Not while uploading (leaving would drop the remaining files), and in a new tab, so the
          failed ones stay here. */}
      {!uploads.pending && (
        <Link href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-base font-medium text-brand hover:underline">
          {linkLabel} (tab baru)
        </Link>
      )}
    </div>
  );
}
