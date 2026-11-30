import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { inReadCommitted, insertLines, insertReversal, loadClosedMonths, nextEntryNo, truncateDescription } from "@ammari/accounting/ledger-write";
import { accountMappings, accounts, journalEntries, privateFiles } from "@ammari/db/schema";
import { monthStartOf } from "@ammari/accounting";
import { getBooksStart } from "@ammari/accounting/runner";
import { ActionError, FieldError, isPostgresErrorCode } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database, type Tx } from "@/lib/db";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import { insertRecordAttachment } from "@/lib/attachments/records";
import { ATTACHMENT_MESSAGES, DEFAULT_JOURNAL_DESCRIPTION } from "@/lib/attachments/rules";
import { privateFileValues } from "@/lib/supplier-payments/private-file-values";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import {
  MANUAL_JOURNAL_MESSAGES,
  normalizeReversalReason,
  validateManualJournal,
  type ManualJournalFormInput,
  type PostableAccountInfo,
  type ValidatedManualJournal,
} from "./manual-journal-input";
import { monthLabel } from "./period-rules";

// Manual journals and their reversal (docs/plans/accounting.md §5, §7 "no edits, ever", Session 4).
// Callers check accounting.view + accounting.manage. Each write is ONE READ COMMITTED transaction
// (the 0049 period-lock trigger refuses any other level): the attachment's private_files
// row, the entry, its lines and the audit entry. The attachment object is stored BEFORE the
// transaction (store-upload.ts), like every private upload. A wrong manual journal is never edited:
// it is reversed (a mirrored entry, dated in the first open month when its own month is closed,
// D-23) and entered again.

const REVERSAL_CLOSED_MESSAGE = "Bulan berubah status saat jurnal dibalik. Muat ulang halaman lalu coba lagi.";

export const OPENING_MESSAGES = {
  /** The opening journal's month (the books' first month, October 2026) is closed. */
  firstMonthClosed: (monthLabel: string) => `${monthLabel} sudah ditutup. Buka kembali ${monthLabel} dulu untuk membalik atau membukukan ulang setoran modal barang.`,
} as const;

/** The 0049 trigger's refusal of a closed month, as the form's message; anything else rethrown. */
export function mapJournalWriteError(error: unknown, closedMonth: { field: string; message: string } | { message: string } = { field: "entryDate", message: MANUAL_JOURNAL_MESSAGES.closedMonth }): never {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const message = cause instanceof Error ? cause.message : "";
  if (isPostgresErrorCode(error, "23514") && /accounting period .* is closed/.test(message)) {
    // A close that committed between the app's check and the insert (the trigger is the backstop).
    if ("field" in closedMonth) throw new FieldError(closedMonth.field, closedMonth.message);
    throw new ActionError(closedMonth.message);
  }
  if (isPostgresErrorCode(error, "23514") && /journal_lines_postable_account|header or inactive/.test(message)) {
    throw new FieldError("lines", MANUAL_JOURNAL_MESSAGES.accountNotPostable);
  }
  throw error;
}

export async function loadPostableAccountMap(db: Database): Promise<Map<string, PostableAccountInfo>> {
  const rows = await db.select({ code: accounts.code, isActive: accounts.isActive, isHeader: accounts.isHeader }).from(accounts);
  return new Map(rows.map((row) => [row.code, { isActive: row.isActive, isHeader: row.isHeader }]));
}

export interface JournalAccountChoice {
  code: string;
  name: string;
  systemKey: string | null;
}

/** Active postable accounts in chart order (the line pickers), with their system key so the
 * templates resolve to today's codes. */
export async function listJournalAccountChoices(db: Database = defaultDb): Promise<JournalAccountChoice[]> {
  const rows = await db
    .select({ code: accounts.code, name: sql<string>`${accounts.name}::text`, systemKey: accounts.systemKey, isActive: accounts.isActive, isHeader: accounts.isHeader })
    .from(accounts)
    .orderBy(asc(accounts.sortOrder), asc(accounts.code));
  return rows.filter((row) => row.isActive && !row.isHeader).map(({ code, name, systemKey }) => ({ code, name, systemKey }));
}

/** account_mappings as mapping key → account code (the templates' "Dibayar dari" and Prive lines). */
export async function loadAccountMappingCodes(db: Database = defaultDb): Promise<Map<string, string>> {
  const rows = await db.select({ mappingKey: accountMappings.mappingKey, accountCode: accountMappings.accountCode }).from(accountMappings);
  return new Map(rows.map((row) => [row.mappingKey, row.accountCode]));
}

/** True for a manual or opening journal, the only kinds that take attachments (0069's trigger is the
 * backstop): checked before a file is stored. */
export async function staffJournalExists(entryId: string, db: Database = defaultDb): Promise<boolean> {
  const [row] = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(and(eq(journalEntries.id, entryId), inArray(journalEntries.kind, ["manual", "opening"])))
    .limit(1);
  return row !== undefined;
}

/** Validates against the accounts and closed months as they are now (call before storing the
 * attachment, so a refused form leaves no object behind). */
export async function prevalidateManualJournal(input: ManualJournalFormInput, db: Database = defaultDb, now: Date = new Date()): Promise<ValidatedManualJournal> {
  const [accountMap, closedMonths, booksStart] = await Promise.all([loadPostableAccountMap(db), loadClosedMonths(db), getBooksStart(db)]);
  return validateManualJournal(input, { today: todayInJakarta(now), booksStart, accounts: accountMap, closedMonths });
}

interface InsertJournalInput {
  kind: "manual" | "opening";
  entryDate: string;
  description: string;
  lines: ValidatedManualJournal["lines"];
  file: StoredPrivateFile | null;
  /** The file's description (record_attachments, 3-200 characters). */
  fileDescription?: string;
  actorStaffUserId: string;
}

/** The entry, its lines and the attachment, in `tx`. The file is the journal's attachment #1 in
 * record_attachments (books-from-october.md §3.4, S7) and also its attachment_file_id, so a rolled-back
 * release (which reads only that column) still shows it. */
export async function insertStaffJournal(tx: Tx, input: InsertJournalInput) {
  if (input.file && input.file.purpose !== "journal_attachment") throw new Error(`expected a journal_attachment file, got ${input.file.purpose}`);
  const fileRow = input.file ? (await tx.insert(privateFiles).values(privateFileValues(input.file, input.actorStaffUserId)).returning())[0] : null;
  if (input.file && !fileRow) throw new Error("failed to insert the journal attachment");
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      entryNo: await nextEntryNo(tx, input.entryDate),
      entryDate: input.entryDate,
      kind: input.kind,
      description: truncateDescription(input.description),
      postedByStaffUserId: input.actorStaffUserId,
      attachmentFileId: fileRow?.id ?? null,
      attachmentFilePurpose: fileRow ? "journal_attachment" : null,
    })
    .returning();
  if (!entry) throw new Error("failed to insert the journal entry");
  await insertLines(tx, entry.id, input.lines);
  const attachment = fileRow
    ? await insertRecordAttachment(tx, {
        target: { type: "journal_entry", id: entry.id },
        fileId: fileRow.id,
        description: input.fileDescription ?? DEFAULT_JOURNAL_DESCRIPTION,
        actorStaffUserId: input.actorStaffUserId,
      })
    : null;
  return { entry, fileRow, attachment };
}

/** "Catat jurnal manual" (plan §5): at least one attachment (books-from-october.md §6.3, S9; further
 * ones through "Tambah lampiran"). Re-validated inside the transaction against the accounts and
 * closed months as they are then; the triggers are the backstop. */
export async function postManualJournal(
  input: ManualJournalFormInput,
  file: StoredPrivateFile,
  actorStaffUserId: string,
  db: Database = defaultDb,
  now: Date = new Date(),
  fileDescription: string = DEFAULT_JOURNAL_DESCRIPTION,
) {
  if (!file) throw new FieldError("attachment", ATTACHMENT_MESSAGES.required);
  try {
    return await inReadCommitted(db, async (tx) => {
      const [accountMap, closedMonths, booksStart] = await Promise.all([loadPostableAccountMap(tx), loadClosedMonths(tx), getBooksStart(tx)]);
      const values = validateManualJournal(input, { today: todayInJakarta(now), booksStart, accounts: accountMap, closedMonths });
      const { entry, fileRow } = await insertStaffJournal(tx, { kind: "manual", ...values, file, fileDescription, actorStaffUserId });
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "create_manual",
        entityType: "journal_entry",
        entityId: entry.id,
        after: { entry, lines: values.lines, file: fileRow },
      });
      return entry;
    });
  } catch (error) {
    mapJournalWriteError(error);
  }
}

/** "Balik jurnal" for a manual or opening journal (plan §7: a wrong manual journal is reversed and
 * re-entered). The target row is locked FOR UPDATE, so two concurrent reversals serialise and the
 * second sees the stamp. System journals are re-derived by the engine, never reversed by hand. */
export async function reverseStaffJournal(entryId: string, reason: string, actorStaffUserId: string, db: Database = defaultDb) {
  const trimmed = normalizeReversalReason(reason);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entryId)) throw new ActionError(MANUAL_JOURNAL_MESSAGES.notFound);
  try {
    return await inReadCommitted(db, async (tx) => {
      const [target] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entryId)).for("update");
      if (!target) throw new ActionError(MANUAL_JOURNAL_MESSAGES.notFound);
      if (target.kind !== "manual" && target.kind !== "opening") throw new ActionError(MANUAL_JOURNAL_MESSAGES.notManual);
      if (target.reversedByEntryId) throw new ActionError(MANUAL_JOURNAL_MESSAGES.alreadyReversed);
      // The opening journal (the 1 Oct in-kind contribution) is dated the books start
      // (journal_entries_opening_date_check, 0068): reversing it into a later month while its month is
      // closed would leave a gap no new opening could fill.
      if (target.kind === "opening" && (await loadClosedMonths(tx)).has(monthStartOf(target.entryDate))) {
        throw new ActionError(OPENING_MESSAGES.firstMonthClosed(monthLabel(monthStartOf(target.entryDate))));
      }
      const reversal = await insertReversal(tx, target, `Pembalik ${target.entryNo}: ${trimmed}`, actorStaffUserId);
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "reverse",
        entityType: "journal_entry",
        entityId: target.id,
        before: target,
        after: { reason: trimmed, reversal },
      });
      return reversal;
    });
  } catch (error) {
    if (error instanceof ActionError) throw error;
    mapJournalWriteError(error, { message: REVERSAL_CLOSED_MESSAGE });
  }
}
