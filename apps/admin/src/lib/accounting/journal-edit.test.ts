import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { auditLog, fiscalPeriods, journalEntries, journalLines, privateFiles, recordAttachments } from "@ammari/db/schema";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { ActionError, FieldError } from "@/lib/errors";
import type { CopyPrivateFile } from "@/lib/attachments/copy-file";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { parseJournalFilters } from "./filters";
import { editManualJournal, JOURNAL_EDIT_MESSAGES, loadJournalForEdit } from "./journal-edit";
import { MANUAL_JOURNAL_MESSAGES } from "./manual-journal-input";
import { postManualJournal } from "./manual-journals";
import { getJournalEditHistory, getJournalTotals, listJournalEntries } from "./queries";
import { getTrialBalance } from "./trial-balance";

// "Ubah jurnal" (docs/plans/accounting-decisions.md D-29) against the real triggers in ammari_test: the
// edit is a reversal + a new journal in one transaction, linked both ways, with the attachments carried
// over; the month and concurrency refusals; the list/totals visibility rule; reports unchanged. Every test
// rolls back; `set constraints all immediate` fires the deferred triggers (balance, 0070's pairing).

/** 8 Dec 2026 (Jakarta): December open, unless a test closes it. */
const IN_DECEMBER = new Date("2026-12-08T05:00:00Z");

const TOPUP = {
  entryDate: "2026-12-03",
  description: "Top-up Saldo Biteship",
  lines: [
    { accountCode: "1-1603", debit: "1.000.000", credit: "" },
    { accountCode: "1-1201", debit: "", credit: "1.000.000" },
  ],
};
const CORRECTED = {
  entryDate: "2026-12-04",
  description: "Top-up Saldo Biteship (dikoreksi)",
  lines: [
    { accountCode: "1-1603", debit: "1.500.000", credit: "" },
    { accountCode: "1-1201", debit: "", credit: "1.500.000" },
  ],
};

function fakeAttachment(): StoredPrivateFile {
  const id = randomUUID();
  const sha = id.replaceAll("-", "").padEnd(64, "c");
  return {
    id,
    purpose: "journal_attachment",
    storageKey: `test/journal_attachment/2026/12/${id}.jpg`,
    processed: {
      body: Buffer.from([1]),
      contentType: "image/jpeg",
      extension: "jpg",
      byteSize: 1,
      sha256: sha,
      originalFilename: "mutasi.jpg",
      originalContentType: "image/jpeg",
      originalByteSize: 1,
      originalSha256: sha,
      jpegQuality: 82,
    },
  };
}

/** The storage copy, without storage: a fresh id and key per call, recorded. */
function fakeCopy(): { copyFile: CopyPrivateFile; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    copyFile: async (source) => {
      calls.push(source.id);
      const id = randomUUID();
      return { id, storageKey: `test/journal_attachment/2026/12/${id}.jpg`, sourceId: source.id };
    },
  };
}

async function deferred(tx: TestTx) {
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error as Error,
  );
}

async function closeMonth(tx: TestTx, month: string, staffId: string) {
  await tx
    .insert(fiscalPeriods)
    .values({ month, status: "closed", closedAt: new Date(), closedByStaffUserId: staffId })
    .onConflictDoUpdate({ target: fiscalPeriods.month, set: { status: "closed", closedAt: new Date(), closedByStaffUserId: staffId } });
}

async function postOriginal(tx: TestTx, staffId: string) {
  const entry = await postManualJournal(TOPUP, fakeAttachment(), staffId, tx, IN_DECEMBER);
  const form = await loadJournalForEdit(entry.id, tx);
  if (!form) throw new Error("the original was not found");
  return { entry, form };
}

describe("editManualJournal (D-29)", () => {
  test("reverses the original and posts the new journal in one transaction, linked both ways, attachments carried over", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const { entry, form } = await postOriginal(tx, staff.id);
      const { copyFile, calls } = fakeCopy();
      const edited = await editManualJournal({ entryId: entry.id, version: form.version, journal: CORRECTED, note: "Salah nominal" }, staff.id, { db: tx, now: IN_DECEMBER, copyFile });
      await deferred(tx);

      const [original] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entry.id));
      const [replacement] = await tx.select().from(journalEntries).where(eq(journalEntries.id, edited.id));
      const [reversal] = await tx.select().from(journalEntries).where(eq(journalEntries.id, original!.reversedByEntryId!));
      expect(replacement!.replacesEntryId).toBe(entry.id);
      expect(replacement!.kind).toBe("manual");
      expect(replacement!.entryDate).toBe("2026-12-04");
      expect(reversal!.kind).toBe("reversal");
      expect(reversal!.entryDate).toBe("2026-12-03");
      expect(reversal!.description).toBe(`Pembalik ${entry.entryNo}: Diubah menjadi ${edited.entryNo}. Salah nominal`);
      // One transaction: every journal_entries.created_at is the transaction start.
      expect(reversal!.createdAt).toEqual(replacement!.createdAt);
      const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, edited.id));
      expect(lines.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
        ["1-1603", 1_500_000, 0],
        ["1-1201", 0, 1_500_000],
      ]);

      // The same file (a server-side copy), the same description, on the new journal; the original keeps its own.
      const carried = await tx.select().from(recordAttachments).where(eq(recordAttachments.journalEntryId, edited.id));
      expect(carried).toHaveLength(1);
      expect(carried[0]!.description).toBe(form.attachments[0]!.description);
      expect(calls).toHaveLength(1);
      const [copiedFile] = await tx.select().from(privateFiles).where(eq(privateFiles.id, carried[0]!.fileId));
      expect(copiedFile!.originalFilename).toBe("mutasi.jpg");
      expect(replacement!.attachmentFileId).toBe(carried[0]!.fileId);
      const kept = await tx.select().from(recordAttachments).where(and(eq(recordAttachments.journalEntryId, entry.id), isNull(recordAttachments.voidedAt)));
      expect(kept).toHaveLength(1);

      const audit = await tx.select().from(auditLog).where(and(eq(auditLog.entityType, "journal_entry"), eq(auditLog.entityId, entry.id), eq(auditLog.action, "edit")));
      expect(audit).toHaveLength(1);
    });
  });

  test("refused when the original's month is closed", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const { entry, form } = await postOriginal(tx, staff.id);
      const { copyFile } = fakeCopy();

      await closeMonth(tx, "2026-12-01", staff.id);
      const oldClosed = await rejection(editManualJournal({ entryId: entry.id, version: form.version, journal: CORRECTED }, staff.id, { db: tx, now: IN_DECEMBER, copyFile }));
      expect(oldClosed).toBeInstanceOf(ActionError);
      expect(oldClosed.message).toBe(JOURNAL_EDIT_MESSAGES.originalMonthClosed("Desember 2026"));
      await expect(loadJournalForEdit(entry.id, tx)).rejects.toThrow(/Desember 2026 sudah ditutup/);
    });
  });

  test("the new date in a closed month gives the closed-month field message", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await closeMonth(tx, "2026-10-01", staff.id);
      await closeMonth(tx, "2026-11-01", staff.id);
      const { entry, form } = await postOriginal(tx, staff.id);
      const error = await rejection(
        editManualJournal({ entryId: entry.id, version: form.version, journal: { ...CORRECTED, entryDate: "2026-11-20" } }, staff.id, { db: tx, now: IN_DECEMBER, copyFile: fakeCopy().copyFile }),
      );
      expect(error).toBeInstanceOf(FieldError);
      expect(error.message).toBe(MANUAL_JOURNAL_MESSAGES.closedMonth);
    });
  });

  test("an automatic journal is never edited", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const [system] = await tx
        .insert(journalEntries)
        .values({ entryNo: "JU-202612-9001", entryDate: "2026-12-05", kind: "system", description: "Uji otomatis", sourceType: "uji", sourceId: randomUUID(), sourceEvent: "posted", ruleVersion: 1 })
        .returning();
      await tx.insert(journalLines).values([
        { entryId: system!.id, lineNo: 1, accountCode: "1-1603", debit: 10, credit: 0 },
        { entryId: system!.id, lineNo: 2, accountCode: "1-1201", debit: 0, credit: 10 },
      ]);
      await expect(loadJournalForEdit(system!.id, tx)).rejects.toThrow(JOURNAL_EDIT_MESSAGES.notManual);
      const error = await rejection(editManualJournal({ entryId: system!.id, version: "0".repeat(64), journal: CORRECTED }, staff.id, { db: tx, now: IN_DECEMBER, copyFile: fakeCopy().copyFile }));
      expect(error.message).toBe(JOURNAL_EDIT_MESSAGES.notManual);
    });
  });

  test("refused when the journal changed since the form opened: edited, reversed, or its attachments changed", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const { entry, form } = await postOriginal(tx, staff.id);
      const { copyFile, calls } = fakeCopy();

      // An attachment description changed after the form was opened.
      await tx
        .update(recordAttachments)
        .set({ description: "Mutasi BCA", descriptionUpdatedAt: new Date(), descriptionUpdatedByStaffUserId: staff.id })
        .where(eq(recordAttachments.journalEntryId, entry.id));
      const stale = await rejection(editManualJournal({ entryId: entry.id, version: form.version, journal: CORRECTED }, staff.id, { db: tx, now: IN_DECEMBER, copyFile }));
      expect(stale.message).toBe(JOURNAL_EDIT_MESSAGES.stale);
      // Nothing was copied for a refused edit.
      expect(calls).toHaveLength(0);

      // The first of two edits from the same form wins; the second is refused.
      const fresh = (await loadJournalForEdit(entry.id, tx))!;
      await editManualJournal({ entryId: entry.id, version: fresh.version, journal: CORRECTED }, staff.id, { db: tx, now: IN_DECEMBER, copyFile });
      const second = await rejection(editManualJournal({ entryId: entry.id, version: fresh.version, journal: CORRECTED }, staff.id, { db: tx, now: IN_DECEMBER, copyFile }));
      expect(second.message).toBe(JOURNAL_EDIT_MESSAGES.alreadyReversed);
      await deferred(tx);
    });
  });

  test("a journal without an attachment must get one first", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const { entry, form } = await postOriginal(tx, staff.id);
      // An old journal without files (legacy): void its only attachment directly, bypassing the triggers.
      await tx.execute(sql`alter table record_attachments disable trigger user`);
      await tx.update(recordAttachments).set({ voidedAt: new Date(), voidedByStaffUserId: staff.id, voidReason: "Uji" }).where(eq(recordAttachments.journalEntryId, entry.id));
      await tx.execute(sql`alter table record_attachments enable trigger user`);
      const current = (await loadJournalForEdit(entry.id, tx))!;
      expect(current.attachments).toHaveLength(0);
      expect(current.version).not.toBe(form.version);
      const error = await rejection(editManualJournal({ entryId: entry.id, version: current.version, journal: CORRECTED }, staff.id, { db: tx, now: IN_DECEMBER, copyFile: fakeCopy().copyFile }));
      expect(error.message).toBe(JOURNAL_EDIT_MESSAGES.noAttachment);
    });
  });
});

describe("Jurnal umum after an edit: list, totals, history and reports", () => {
  test("by default the superseded pair is hidden from the list and its totals; the toggle shows it; reports count everything", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const range = { from: "2026-12-01", to: "2026-12-31" };
      const filters = parseJournalFilters(range, "2026-12-08");
      const historyFilters = parseJournalFilters({ ...range, history: "1" }, "2026-12-08");
      const tbBefore = await getTrialBalance(range, tx, IN_DECEMBER);
      const totalsBefore = await getJournalTotals(filters, tx);

      const { entry, form } = await postOriginal(tx, staff.id);
      const edited = await editManualJournal({ entryId: entry.id, version: form.version, journal: CORRECTED }, staff.id, { db: tx, now: IN_DECEMBER, copyFile: fakeCopy().copyFile });
      await deferred(tx);

      const visible = (await listJournalEntries(filters, "1", "100", tx)).rows.map((row) => row.id);
      expect(visible).toContain(edited.id);
      expect(visible).not.toContain(entry.id);
      const [original] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entry.id));
      expect(visible).not.toContain(original!.reversedByEntryId);
      const latest = (await listJournalEntries(filters, "1", "100", tx)).rows.find((row) => row.id === edited.id)!;
      expect(latest.replacesEntryNo).toBe(entry.entryNo);
      expect(latest.canEdit).toBe(true);

      const all = (await listJournalEntries(historyFilters, "1", "100", tx)).rows;
      expect(all.map((row) => row.id)).toEqual(expect.arrayContaining([entry.id, edited.id, original!.reversedByEntryId!]));
      const old = all.find((row) => row.id === entry.id)!;
      expect(old.replacedByEntryNo).toBe(edited.entryNo);
      expect(old.canEdit).toBe(false);
      expect(all.find((row) => row.id === original!.reversedByEntryId)!.isEditReversal).toBe(true);

      // Totals follow the list's rule exactly: hidden pair out (it nets to zero anyway), toggle in.
      const totals = await getJournalTotals(filters, tx);
      expect(totals.debit - totalsBefore.debit).toBe(1_500_000);
      const withHistory = await getJournalTotals(historyFilters, tx);
      expect(withHistory.debit - totals.debit).toBe(2_000_000);

      // History of the latest version: the original and its reversal.
      const history = await getJournalEditHistory(edited.id, tx);
      expect(history.map((row) => row.id).sort()).toEqual([entry.id, original!.reversedByEntryId!].sort());

      // Neraca saldo counts every journal: the net is the corrected amount only.
      const tbAfter = await getTrialBalance(range, tx, IN_DECEMBER);
      const net = (tb: typeof tbAfter, code: string) => {
        const row = tb.rows.find((item) => item.code === code);
        return row ? row.closingDebit - row.closingCredit : 0;
      };
      expect(net(tbAfter, "1-1603") - net(tbBefore, "1-1603")).toBe(1_500_000);
      expect(net(tbAfter, "1-1201") - net(tbBefore, "1-1201")).toBe(-1_500_000);
      expect(tbAfter.totals.debit - tbBefore.totals.debit).toBe(1_000_000 * 2 + 1_500_000);
      expect(tbAfter.balanced).toBe(true);
    });
  });
});
