import {
  RECORD_ATTACHMENT_DESCRIPTION_MAX,
  RECORD_ATTACHMENT_DESCRIPTION_MIN,
  RECORD_ATTACHMENT_MAX_ACTIVE,
  RECORD_ATTACHMENT_VOID_REASON_MAX,
  RECORD_ATTACHMENT_VOID_REASON_MIN,
} from "@ammari/db/schema";

// Attachments with descriptions: the messages and checks the uploader and the detail view share with
// the server (docs/plans/books-from-october.md §6.2, §7.2; sessions S7, S8). Client-safe (no server
// imports). rules.ts applies these on the server; migration 0069 is the backstop. No em dash in
// user-facing text.

export const ATTACHMENT_LIMITS = {
  max: RECORD_ATTACHMENT_MAX_ACTIVE,
  descriptionMin: RECORD_ATTACHMENT_DESCRIPTION_MIN,
  descriptionMax: RECORD_ATTACHMENT_DESCRIPTION_MAX,
  reasonMin: RECORD_ATTACHMENT_VOID_REASON_MIN,
  reasonMax: RECORD_ATTACHMENT_VOID_REASON_MAX,
} as const;

export const ATTACHMENT_MESSAGES = {
  required: "Lampiran wajib diisi, minimal 1 file.",
  tooMany: `Maksimal ${RECORD_ATTACHMENT_MAX_ACTIVE} lampiran per catatan.`,
  description: `Keterangan lampiran ${RECORD_ATTACHMENT_DESCRIPTION_MIN} sampai ${RECORD_ATTACHMENT_DESCRIPTION_MAX} karakter.`,
  reasonRequired: "Alasan wajib diisi.",
  reasonLength: `Alasan ${RECORD_ATTACHMENT_VOID_REASON_MIN} sampai ${RECORD_ATTACHMENT_VOID_REASON_MAX} karakter.`,
  lastActive: "Lampiran terakhir tidak bisa dihapus. Pakai Ganti file, atau tambahkan lampiran lain dulu.",
  notFound: "Lampiran tidak ditemukan.",
  recordNotFound: "Catatan tidak ditemukan.",
  alreadyVoided: "Lampiran ini sudah dihapus atau diganti.",
  targetNotAllowed: "Catatan ini tidak bisa diberi lampiran.",
} as const;

/** What the counter shows and the limits apply to: the trimmed text, counted in code points as the
 * database's char_length does (an emoji is 1, not 2). */
export function descriptionLength(description: string): number {
  return Array.from(description.trim()).length;
}

export function descriptionProblem(description: string): string | null {
  const length = descriptionLength(description);
  const ok = length >= ATTACHMENT_LIMITS.descriptionMin && length <= ATTACHMENT_LIMITS.descriptionMax;
  return ok ? null : ATTACHMENT_MESSAGES.description;
}

export function voidReasonProblem(reason: string): string | null {
  const length = reason.trim().length;
  if (length === 0) return ATTACHMENT_MESSAGES.reasonRequired;
  const ok = length >= ATTACHMENT_LIMITS.reasonMin && length <= ATTACHMENT_LIMITS.reasonMax;
  return ok ? null : ATTACHMENT_MESSAGES.reasonLength;
}

/** How many more files fit next to `used` ones. */
export function attachmentSlotsLeft(used: number): number {
  return Math.max(0, ATTACHMENT_LIMITS.max - used);
}

export interface AttachmentDraftProblems {
  /** About the list as a whole: no file, or too many. */
  list: string | null;
  /** By draft key. */
  descriptions: Record<string, string>;
}

/** The files of a new money-out record before saving: 1-10, each with a description. Null when fine. */
export function attachmentDraftProblems(drafts: readonly { key: string; description: string }[]): AttachmentDraftProblems | null {
  const list = drafts.length === 0 ? ATTACHMENT_MESSAGES.required : drafts.length > ATTACHMENT_LIMITS.max ? ATTACHMENT_MESSAGES.tooMany : null;
  const descriptions: Record<string, string> = {};
  for (const draft of drafts) {
    const problem = descriptionProblem(draft.description);
    if (problem) descriptions[draft.key] = problem;
  }
  return list === null && Object.keys(descriptions).length === 0 ? null : { list, descriptions };
}

export function attachmentCountLabel(count: number): string {
  return count > 0 ? `${count} lampiran` : "Tanpa lampiran";
}
