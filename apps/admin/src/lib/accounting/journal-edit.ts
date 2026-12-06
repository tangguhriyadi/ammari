import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { inReadCommitted, insertLines, insertReversal, loadClosedMonths, nextEntryNo, truncateDescription } from "@ammari/accounting/ledger-write";
import { monthStartOf } from "@ammari/accounting";
import { getBooksStart, lockMidtransPayout } from "@ammari/accounting/runner";
import { isPostgresConstraintViolation } from "@ammari/commerce/errors";
import { journalEntries, journalLines, midtransPayoutCoverageJournals, privateFiles, recordAttachments, type PrivateFileContentType } from "@ammari/db/schema";
import { ActionError, FieldError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database } from "@/lib/db";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import { insertRecordAttachment } from "@/lib/attachments/records";
import { copyPrivateFile, type CopyPrivateFile, type PrivateFileCopy } from "@/lib/attachments/copy-file";
import { MAX_EDIT_NOTE_LENGTH, validateManualJournal, type ManualJournalFormInput } from "./manual-journal-input";
import { loadPostableAccountMap, mapJournalWriteError } from "./manual-journals";
import { monthLabel } from "./period-rules";

// "Ubah jurnal" for a manual journal (docs/plans/accounting-decisions.md D-29). Never an overwrite: in ONE
// READ COMMITTED transaction the original is reversed (the existing reversal path, dated in its own month,
// which must be open) and the corrected journal is posted with replaces_entry_id = the original. The
// original's active attachments carry over: each stored object is copied server-side BEFORE the transaction
// (copy-file.ts) and gets its own private_files and record_attachments rows on the new journal, with the
// same description. Migration 0070's deferred trigger re-checks the pairing at commit; the 0049 triggers
// re-check the months, the balance and the accounts.
//
// Concurrency: the edit form carries the version it was opened on (journalVersion: the reversal stamp and
// the active attachments). The original row is locked FOR UPDATE (the same lock "Balik", "Tambah
// lampiran" and the attachment triggers take), the version is recomputed under it, and a mismatch is
// refused, so an edit never carries over a set of files the user did not see, and two edits of one
// journal serialise: the second sees the first's reversal.
//
// A journal that covers Midtrans payouts ("booked by hand", midtrans-payout-email.md §7) hands its links to
// the replacement in the same transaction. Those payouts' advisory locks are taken FIRST, before the journal
// row and any month lock: the same order as "Tandai sudah dicatat manual" and the posting runner.

export const JOURNAL_EDIT_MESSAGES = {
  notFound: "Jurnal tidak ditemukan.",
  notManual: "Hanya jurnal manual yang bisa diubah. Jurnal otomatis diubah lewat catatan sumbernya.",
  alreadyReversed: "Jurnal ini sudah dibalik atau sudah diubah, jadi tidak bisa diubah lagi.",
  originalMonthClosed: (label: string) => `${label} sudah ditutup. Jurnal di bulan yang sudah ditutup tidak bisa diubah; buat jurnal koreksi di bulan yang masih terbuka.`,
  stale: "Jurnal ini berubah sejak formulir dibuka (dibalik, diubah, atau lampirannya berubah). Muat ulang halaman lalu coba lagi.",
  noAttachment: "Jurnal ini belum punya lampiran. Tambahkan lampiran di halaman jurnal dulu, lalu ubah jurnalnya.",
  noteTooLong: "Catatan perubahan maksimal 200 karakter.",
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ActiveAttachment {
  id: string;
  description: string;
  fileId: string;
  filePurpose: "journal_attachment";
  storageKey: string;
  contentType: PrivateFileContentType;
  byteSize: number;
  sha256: string;
  originalFilename: string;
  originalContentType: string;
  originalByteSize: number;
  originalSha256: string;
  uploadedByStaffUserId: string;
}

async function loadActiveAttachments(db: Database, entryId: string): Promise<ActiveAttachment[]> {
  const rows = await db
    .select({
      id: recordAttachments.id,
      description: recordAttachments.description,
      fileId: privateFiles.id,
      storageKey: privateFiles.storageKey,
      contentType: privateFiles.contentType,
      byteSize: privateFiles.byteSize,
      sha256: privateFiles.sha256,
      originalFilename: privateFiles.originalFilename,
      originalContentType: privateFiles.originalContentType,
      originalByteSize: privateFiles.originalByteSize,
      originalSha256: privateFiles.originalSha256,
      uploadedByStaffUserId: privateFiles.uploadedByStaffUserId,
    })
    .from(recordAttachments)
    .innerJoin(privateFiles, eq(privateFiles.id, recordAttachments.fileId))
    .where(and(eq(recordAttachments.journalEntryId, entryId), isNull(recordAttachments.voidedAt)))
    .orderBy(asc(recordAttachments.createdAt), asc(recordAttachments.id));
  return rows.map((row) => ({ ...row, filePurpose: "journal_attachment" as const }));
}

/** The token an edit form carries: what the edit would act on (the reversal stamp, the active
 * attachments and their descriptions). */
export function journalVersion(entry: { id: string; reversedByEntryId: string | null }, attachments: readonly { id: string; description: string }[]): string {
  const payload = JSON.stringify([entry.id, entry.reversedByEntryId, attachments.map((row) => [row.id, row.description])]);
  return createHash("sha256").update(payload).digest("hex");
}

export interface JournalForEdit {
  id: string;
  entryNo: string;
  entryDate: string;
  description: string;
  lines: { accountCode: string; debit: number; credit: number; memo: string | null }[];
  attachments: { id: string; description: string; originalFilename: string; contentType: PrivateFileContentType }[];
  version: string;
}

/** Why a journal cannot be edited right now, or null. `closedMonths` as loadClosedMonths returns it. */
export function editRefusal(
  entry: { kind: string; reversedByEntryId: string | null; entryDate: string },
  closedMonths: ReadonlySet<string>,
): string | null {
  if (entry.kind !== "manual") return JOURNAL_EDIT_MESSAGES.notManual;
  if (entry.reversedByEntryId !== null) return JOURNAL_EDIT_MESSAGES.alreadyReversed;
  const month = monthStartOf(entry.entryDate);
  if (closedMonths.has(month)) return JOURNAL_EDIT_MESSAGES.originalMonthClosed(monthLabel(month));
  return null;
}

/** The edit form's starting point, or null for an unknown id. Throws ActionError when the journal
 * cannot be edited (the page shows the message). */
export async function loadJournalForEdit(entryId: string, db: Database = defaultDb): Promise<JournalForEdit | null> {
  if (!UUID.test(entryId)) return null;
  const [entry] = await db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).limit(1);
  if (!entry) return null;
  const refusal = editRefusal(entry, await loadClosedMonths(db));
  if (refusal) throw new ActionError(refusal);
  const [lines, attachments] = await Promise.all([
    db
      .select({ accountCode: journalLines.accountCode, debit: journalLines.debit, credit: journalLines.credit, memo: journalLines.memo })
      .from(journalLines)
      .where(eq(journalLines.entryId, entry.id))
      .orderBy(asc(journalLines.lineNo)),
    loadActiveAttachments(db, entry.id),
  ]);
  return {
    id: entry.id,
    entryNo: entry.entryNo,
    entryDate: entry.entryDate,
    description: entry.description,
    lines,
    attachments: attachments.map((row) => ({ id: row.id, description: row.description, originalFilename: row.originalFilename, contentType: row.contentType })),
    version: journalVersion(entry, attachments),
  };
}

export interface EditManualJournalInput {
  entryId: string;
  version: string;
  journal: ManualJournalFormInput;
  /** Optional, appended to the reversal's reason "Diubah menjadi JU-…". */
  note?: string | null;
}

function normalizeNote(note: string | null | undefined): string | null {
  const trimmed = (note ?? "").trim();
  if (trimmed === "") return null;
  if (trimmed.length > MAX_EDIT_NOTE_LENGTH) throw new FieldError("note", JOURNAL_EDIT_MESSAGES.noteTooLong);
  return trimmed;
}

async function coveredPayoutIds(db: Database, entryId: string): Promise<string[]> {
  const rows = await db
    .select({ payoutId: midtransPayoutCoverageJournals.payoutId })
    .from(midtransPayoutCoverageJournals)
    .where(eq(midtransPayoutCoverageJournals.journalEntryId, entryId))
    .orderBy(asc(midtransPayoutCoverageJournals.payoutId));
  return rows.map((row) => row.payoutId);
}

/** "Simpan perubahan": reverse + repost in one transaction. Returns the new journal. Callers check
 * accounting.view + accounting.manage. */
export async function editManualJournal(
  input: EditManualJournalInput,
  actorStaffUserId: string,
  options: { db?: Database; now?: Date; copyFile?: CopyPrivateFile } = {},
) {
  const db = options.db ?? defaultDb;
  const now = options.now ?? new Date();
  const copyFile = options.copyFile ?? copyPrivateFile;
  if (!UUID.test(input.entryId)) throw new ActionError(JOURNAL_EDIT_MESSAGES.notFound);
  const note = normalizeNote(input.note);

  // Every check once before anything is copied, so a refused edit leaves no object behind.
  const [before] = await db.select().from(journalEntries).where(eq(journalEntries.id, input.entryId)).limit(1);
  if (!before) throw new ActionError(JOURNAL_EDIT_MESSAGES.notFound);
  const [closedBefore, accountMap, booksStart] = await Promise.all([loadClosedMonths(db), loadPostableAccountMap(db), getBooksStart(db)]);
  const refusal = editRefusal(before, closedBefore);
  if (refusal) throw new ActionError(refusal);
  const attachmentsBefore = await loadActiveAttachments(db, before.id);
  if (journalVersion(before, attachmentsBefore) !== input.version) throw new ActionError(JOURNAL_EDIT_MESSAGES.stale);
  if (attachmentsBefore.length === 0) throw new ActionError(JOURNAL_EDIT_MESSAGES.noAttachment);
  validateManualJournal(input.journal, { today: todayInJakarta(now), booksStart, accounts: accountMap, closedMonths: closedBefore });

  const copies: PrivateFileCopy[] = [];
  for (const attachment of attachmentsBefore) {
    copies.push(await copyFile({ id: attachment.fileId, purpose: attachment.filePurpose, storageKey: attachment.storageKey, contentType: attachment.contentType }));
  }

  try {
    return await inReadCommitted(db, async (tx) => {
      const locked = await coveredPayoutIds(tx, input.entryId);
      for (const payoutId of locked) await lockMidtransPayout(tx, payoutId);
      const [target] = await tx.select().from(journalEntries).where(eq(journalEntries.id, input.entryId)).for("update");
      if (!target) throw new ActionError(JOURNAL_EDIT_MESSAGES.notFound);
      const closedMonths = await loadClosedMonths(tx);
      const lockedRefusal = editRefusal(target, closedMonths);
      if (lockedRefusal) throw new ActionError(lockedRefusal === JOURNAL_EDIT_MESSAGES.alreadyReversed ? JOURNAL_EDIT_MESSAGES.stale : lockedRefusal);
      const attachments = await loadActiveAttachments(tx, target.id);
      if (journalVersion(target, attachments) !== input.version) throw new ActionError(JOURNAL_EDIT_MESSAGES.stale);
      const values = validateManualJournal(input.journal, {
        today: todayInJakarta(now),
        booksStart: await getBooksStart(tx),
        accounts: await loadPostableAccountMap(tx),
        closedMonths,
      });

      // The copies, in the order of the original's attachments (the version pins the same set).
      const fileRows = [];
      for (const [index, attachment] of attachments.entries()) {
        const copy = copies[index];
        if (!copy || copy.sourceId !== attachment.fileId) throw new ActionError(JOURNAL_EDIT_MESSAGES.stale);
        const [fileRow] = await tx
          .insert(privateFiles)
          .values({
            id: copy.id,
            purpose: attachment.filePurpose,
            storageKey: copy.storageKey,
            contentType: attachment.contentType,
            byteSize: attachment.byteSize,
            sha256: attachment.sha256,
            originalFilename: attachment.originalFilename,
            originalContentType: attachment.originalContentType,
            originalByteSize: attachment.originalByteSize,
            originalSha256: attachment.originalSha256,
            uploadedByStaffUserId: attachment.uploadedByStaffUserId,
          })
          .returning();
        if (!fileRow) throw new Error("failed to insert the copied journal attachment");
        fileRows.push({ fileRow, description: attachment.description });
      }

      const firstFile = fileRows[0]?.fileRow ?? null;
      const [entry] = await tx
        .insert(journalEntries)
        .values({
          entryNo: await nextEntryNo(tx, values.entryDate),
          entryDate: values.entryDate,
          kind: "manual",
          description: truncateDescription(values.description),
          postedByStaffUserId: actorStaffUserId,
          // Attachment #1's file, so a rolled-back release (which reads only this column) still shows it.
          attachmentFileId: firstFile?.id ?? null,
          attachmentFilePurpose: firstFile ? "journal_attachment" : null,
          replacesEntryId: target.id,
        })
        .returning();
      if (!entry) throw new Error("failed to insert the replacement journal");
      await insertLines(tx, entry.id, values.lines);
      for (const { fileRow, description } of fileRows) {
        await insertRecordAttachment(tx, { target: { type: "journal_entry", id: entry.id }, fileId: fileRow.id, description, actorStaffUserId });
      }

      const reason = `Diubah menjadi ${entry.entryNo}${note ? `. ${note}` : ""}`;
      const reversal = await insertReversal(tx, target, `Pembalik ${target.entryNo}: ${reason}`, actorStaffUserId);
      // insertReversal dates it in the first open month when the original's is closed: refused above,
      // and by 0070's deferred trigger at commit.
      if (reversal.entryDate !== target.entryDate) throw new ActionError(JOURNAL_EDIT_MESSAGES.originalMonthClosed(monthLabel(monthStartOf(target.entryDate))));

      // Re-read under the journal's row lock, which a new link waits for: one added since the locks above
      // means this edit does not hold its payout's lock, so it is refused and can simply be retried.
      const covered = await coveredPayoutIds(tx, target.id);
      if (covered.some((payoutId) => !locked.includes(payoutId))) throw new ActionError(JOURNAL_EDIT_MESSAGES.stale);
      if (covered.length > 0) {
        await tx.update(midtransPayoutCoverageJournals).set({ journalEntryId: entry.id }).where(eq(midtransPayoutCoverageJournals.journalEntryId, target.id));
        for (const payoutId of covered) {
          await writeAuditLog(tx, {
            actorStaffUserId,
            action: "move_coverage_link",
            entityType: "midtrans_payout",
            entityId: payoutId,
            after: { fromEntryNo: target.entryNo, toEntryNo: entry.entryNo },
          });
        }
      }

      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "edit",
        entityType: "journal_entry",
        entityId: target.id,
        before: { entry: target },
        after: { reason, note, reversal, replacement: entry, lines: values.lines, files: fileRows.map(({ fileRow }) => fileRow.id) },
      });
      return { ...entry, reversalEntryNo: reversal.entryNo };
    });
  } catch (error) {
    if (error instanceof ActionError || error instanceof FieldError) throw error;
    // Two edits racing past the unlocked checks: the second's unique replaces_entry_id or trigger.
    if (isPostgresConstraintViolation(error, "23505", ["journal_entries_replaces_entry_id_unique"])) throw new ActionError(JOURNAL_EDIT_MESSAGES.stale);
    if (isPostgresConstraintViolation(error, "23514", ["journal_entries_replacement"])) throw new ActionError(JOURNAL_EDIT_MESSAGES.stale);
    mapJournalWriteError(error);
  }
}
