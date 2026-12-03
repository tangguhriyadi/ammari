"use server";

import { z } from "zod";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { addUploadedAttachment } from "@/lib/attachments/add-upload";
import { findAttachmentHashUses } from "@/lib/attachments/duplicates";
import { ATTACHMENT_MANAGE_PERMISSIONS, ATTACHMENT_MESSAGES, normalizeAttachmentDescription } from "@/lib/attachments/rules";
import { ActionError, FieldError } from "@/lib/errors";
import { fieldErrorsOf, firstIssue, text, uploadedFile } from "@/lib/supplier-payments/form-input";
import { lineRows, optionalAttachment, storeJournalAttachment } from "@/lib/accounting/journal-form-data";
import { MANUAL_JOURNAL_MESSAGES, MAX_REVERSAL_REASON_LENGTH } from "@/lib/accounting/manual-journal-input";
import { staffJournalExists, postManualJournal, prevalidateManualJournal, reverseStaffJournal } from "@/lib/accounting/manual-journals";
import { editManualJournal, JOURNAL_EDIT_MESSAGES } from "@/lib/accounting/journal-edit";

// Manual journals (docs/plans/accounting.md §5, §7, Session 4): accounting.view + accounting.manage,
// checked here on the server for every call.

// The same keys that manage a journal's attachments.
const KEYS = ATTACHMENT_MANAGE_PERMISSIONS.journal_entry;
const INVALID = "Input tidak valid. Muat ulang halaman.";

/** "Simpan jurnal": validate everything, then store attachment #1, then ONE transaction for the
 * attachment rows, the entry, its lines and the audit entries. At least one attachment
 * (books-from-october.md §6.3); the form sends further files afterwards, one at a time, with
 * addJournalAttachmentAction. */
export async function postManualJournalAction(formData: FormData): Promise<ActionResult<{ entryId: string; entryNo: string }>> {
  const session = await requireAllPermissions(KEYS);
  const entryDate = formData.get("entryDate");
  const description = formData.get("description");
  const lines = lineRows(formData);
  if (typeof entryDate !== "string" || typeof description !== "string" || lines === null) return { ok: false, error: INVALID };
  const attachment = optionalAttachment(formData);
  if ("error" in attachment) return { ok: false, error: attachment.error, fieldErrors: { attachment: attachment.error } };
  const { file } = attachment;

  return runAction(async () => {
    const input = { entryDate, description, lines };
    // Every rule before storing anything, so a refused form leaves no object behind.
    await prevalidateManualJournal(input);
    if (file === null) throw new FieldError("attachment", ATTACHMENT_MESSAGES.required);
    const fileDescription = normalizeAttachmentDescription(text(formData, "attachmentDescription") ?? "", "attachmentDescription");
    const stored = await storeJournalAttachment(file);
    if (!stored) throw new Error("the journal's attachment was not stored");
    const entry = await postManualJournal(input, stored, session.staffUser.id, undefined, undefined, fileDescription);
    revalidateAdmin("/accounting");
    return { entryId: entry.id, entryNo: entry.entryNo };
  });
}

const addSchema = z.object({ entryId: z.string().uuid(MANUAL_JOURNAL_MESSAGES.notFound), description: z.string() });

/** "Tambah lampiran" on a manual or opening journal, and the second and later files of a new one
 * (books-from-october.md §6.1, B11). Any time, also after a reversal and in a closed month. The
 * record type is fixed here; the database refuses a system or reversal journal. */
export async function addJournalAttachmentAction(formData: FormData): Promise<ActionResult> {
  const session = await requireAllPermissions(KEYS);
  const parsed = addSchema.safeParse({ entryId: text(formData, "entryId") ?? "", description: text(formData, "description") ?? "" });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error), fieldErrors: fieldErrorsOf(parsed.error) };
  const upload = uploadedFile(formData, "file", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { file: upload.error } };
  return runAction(async () => {
    // Read-only, before storing anything, so a stale id leaves no unreferenced object behind.
    if (!(await staffJournalExists(parsed.data.entryId))) throw new ActionError(MANUAL_JOURNAL_MESSAGES.notFound);
    await addUploadedAttachment({ type: "journal_entry", id: parsed.data.entryId }, upload.file, parsed.data.description, session.staffUser.id);
    revalidateAdmin("/accounting");
    return undefined;
  });
}

/** Advisory only. A record is named only to a viewer who may open its files. */
export async function findJournalAttachmentDuplicatesAction(input: { sha256: string }): Promise<ActionResult<{ documentNos: string[] }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(input);
  if (!parsed.success) return { ok: true, data: { documentNos: [] } };
  return runAction(async () => ({ documentNos: await findAttachmentHashUses(parsed.data.sha256, session.permissionKeys) }));
}

const reverseSchema = z.object({
  id: z.string().uuid(MANUAL_JOURNAL_MESSAGES.notFound),
  reason: z.string().trim().min(1, MANUAL_JOURNAL_MESSAGES.reasonRequired).max(MAX_REVERSAL_REASON_LENGTH, MANUAL_JOURNAL_MESSAGES.reasonTooLong),
});

/** "Balik jurnal" for a manual or opening journal, with a required reason. */
export async function reverseJournalAction(input: z.input<typeof reverseSchema>): Promise<ActionResult<{ entryNo: string }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = reverseSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const message = issue?.message ?? INVALID;
    return { ok: false, error: message, fieldErrors: issue?.path[0] === "reason" ? { reason: message } : undefined };
  }
  return runAction(async () => {
    const reversal = await reverseStaffJournal(parsed.data.id, parsed.data.reason, session.staffUser.id);
    revalidateAdmin("/accounting");
    return { entryNo: reversal.entryNo };
  });
}

/** "Ubah jurnal" (D-29): reverse the manual journal and post the corrected one, in one transaction, with
 * its attachments carried over. Refused when the journal changed since the form was opened (`version`),
 * when its month or the new date's month is closed, and for anything but an active manual journal. */
export async function editManualJournalAction(formData: FormData): Promise<ActionResult<{ entryId: string; entryNo: string }>> {
  const session = await requireAllPermissions(KEYS);
  const entryId = formData.get("entryId");
  const version = formData.get("version");
  const entryDate = formData.get("entryDate");
  const description = formData.get("description");
  const note = formData.get("note");
  const lines = lineRows(formData);
  if (
    typeof entryId !== "string" ||
    typeof version !== "string" ||
    !/^[0-9a-f]{64}$/.test(version) ||
    typeof entryDate !== "string" ||
    typeof description !== "string" ||
    (note !== null && typeof note !== "string") ||
    lines === null
  ) {
    return { ok: false, error: INVALID };
  }
  if (!z.string().uuid().safeParse(entryId).success) return { ok: false, error: JOURNAL_EDIT_MESSAGES.notFound };
  return runAction(async () => {
    const entry = await editManualJournal({ entryId, version, journal: { entryDate, description, lines }, note }, session.staffUser.id);
    revalidateAdmin("/accounting");
    return { entryId: entry.id, entryNo: entry.entryNo };
  });
}
