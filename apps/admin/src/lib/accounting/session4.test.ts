import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  accessoryMovements,
  auditLog,
  fiscalPeriods,
  journalEntries,
  journalLines,
  payments,
  postingIssues,
  privateFiles,
  purchases,
  supplierPayments,
  suppliers,
} from "@ammari/db/schema";
import { checkoutOrderValues, insertAccessory, insertOrder, insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { ActionError, FieldError } from "@/lib/errors";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { parseLedgerFilters } from "./filters";
import { MANUAL_JOURNAL_MESSAGES } from "./manual-journal-input";
import { insertStaffJournal, OPENING_MESSAGES, postManualJournal, staffJournalExists, reverseStaffJournal } from "./manual-journals";
import { getStaffJournalEntry } from "./queries";
import { buildOpeningLines, contributionItems, getActiveOpening, OPENING_BALANCE_MESSAGES, postOpeningBalance, proposeOpeningBalances, type OpeningProposal } from "./opening-balance";
import { PERIOD_MESSAGES } from "./period-rules";
import { closePeriod, listPeriods, reopenPeriod } from "./periods";
import { getLedger } from "./queries";
import { getTrialBalance } from "./trial-balance";
import { postPendingContributionForTest } from "./testing/pre-october";

// Session 4 against the real triggers in ammari_test (docs/plans/accounting.md §5, §6, §7; D-22,
// D-23): manual journals (attachment, audit, reversal), period close/reopen, the opening balance
// wizard, Neraca saldo and the one set of books from 1 Oct 2026 (books-from-october.md §4.6, S5; the
// December trial month is gone since migration 0068). Every test rolls back;
// `set constraints all immediate` makes the deferred balance and reversal-mirror triggers check
// what was written before the rollback.

const IN_JANUARY = new Date("2027-01-20T05:00:00Z");
const IN_MARCH = new Date("2027-03-15T05:00:00Z");
/** 8 Dec 2026 (Jakarta): October and November have ended, December has not. */
const IN_DECEMBER = new Date("2026-12-08T05:00:00Z");
/** 20 Oct 2026 (Jakarta): inside the books' first month. */
const IN_OCTOBER = new Date("2026-10-20T05:00:00Z");

async function checkDeferred(tx: TestTx) {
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

function fakeAttachment(): StoredPrivateFile {
  const id = randomUUID();
  const sha = id.replaceAll("-", "").padEnd(64, "b");
  return {
    id,
    purpose: "journal_attachment",
    storageKey: `test/journal_attachment/2027/01/${id}.jpg`,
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

const TOPUP = {
  entryDate: "2027-01-15",
  description: "Top-up Saldo Biteship",
  lines: [
    { accountCode: "1-1603", debit: "1.000.000", credit: "" },
    { accountCode: "1-1201", debit: "", credit: "1.000.000" },
  ],
};

async function sidesOf(tx: TestTx, entryId: string): Promise<string[]> {
  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entryId)).orderBy(asc(journalLines.lineNo));
  return lines.map((line) => (line.debit > 0 ? `Dr ${line.accountCode} ${line.debit}` : `Cr ${line.accountCode} ${line.credit}`));
}

async function auditActions(tx: TestTx, entityType: string, entityId: string) {
  return tx.select({ action: auditLog.action, actor: auditLog.actorStaffUserId, after: auditLog.after }).from(auditLog).where(and(eq(auditLog.entityType, entityType), eq(auditLog.entityId, entityId)));
}

async function closeDirectly(tx: TestTx, month: string, staffId: string) {
  await tx.insert(fiscalPeriods).values({ month, status: "closed", closedAt: new Date(), closedByStaffUserId: staffId });
}

describe("manual journals (plan §5)", () => {
  test("a new manual journal needs an attachment (books-from-october.md §6.3, S9)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const error = await rejection(postManualJournal(TOPUP, null as never, staff.id, tx, IN_JANUARY));
      expect(error).toBeInstanceOf(FieldError);
      expect(error.message).toBe("Lampiran wajib diisi, minimal 1 file.");
    });
  });

  test("a balanced journal with an attachment: entry, lines, attachment row and audit in one write", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const file = fakeAttachment();
      const entry = await postManualJournal(TOPUP, file, staff.id, tx, IN_JANUARY);
      await checkDeferred(tx);

      expect(entry).toMatchObject({ kind: "manual", entryDate: "2027-01-15", postedByStaffUserId: staff.id, attachmentFileId: file.id, attachmentFilePurpose: "journal_attachment" });
      expect(entry.entryNo).toMatch(/^JU-202701-\d{4}$/);
      // Its detail page and the Jurnal Umum count read record_attachments.
      expect((await getStaffJournalEntry(entry.id, tx))?.attachmentCount).toBe(1);
      expect(await getStaffJournalEntry("bukan-uuid", tx)).toBeNull();
      expect(await sidesOf(tx, entry.id)).toEqual(["Dr 1-1603 1000000", "Cr 1-1201 1000000"]);
      const [fileRow] = await tx.select().from(privateFiles).where(eq(privateFiles.id, file.id));
      expect(fileRow?.purpose).toBe("journal_attachment");
      expect((await auditActions(tx, "journal_entry", entry.id)).map((row) => [row.action, row.actor])).toEqual([["create_manual", staff.id]]);
      // "Tambah lampiran" pre-checks the kind before storing a file: a reversal takes none.
      expect(await staffJournalExists(entry.id, tx)).toBe(true);
      const reversal = await reverseStaffJournal(entry.id, "Uji pra-cek", staff.id, tx);
      expect(await staffJournalExists(reversal.id, tx)).toBe(false);
    });
  });

  test("a closed month refuses a manual journal with the form's message (D-23)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await closeDirectly(tx, "2027-01-01", staff.id);
      const error = await rejection(postManualJournal(TOPUP, fakeAttachment(), staff.id, tx, new Date("2027-02-05T05:00:00Z")));
      expect(error).toBeInstanceOf(FieldError);
      expect(error.message).toBe(MANUAL_JOURNAL_MESSAGES.closedMonth);
    });
  });

  test("reverse: a mirrored entry stamped on the original, audited with the reason; never twice; never a system journal", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const entry = await postManualJournal(TOPUP, fakeAttachment(), staff.id, tx, IN_JANUARY);
      const reversal = await reverseStaffJournal(entry.id, "Salah nominal", staff.id, tx);
      await checkDeferred(tx);

      expect(reversal.entryDate).toBe("2027-01-15");
      expect(await sidesOf(tx, reversal.id)).toEqual(["Cr 1-1603 1000000", "Dr 1-1201 1000000"]);
      const [original] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entry.id));
      expect(original?.reversedByEntryId).toBe(reversal.id);
      const audits = await auditActions(tx, "journal_entry", entry.id);
      expect(audits.map((row) => row.action)).toEqual(["create_manual", "reverse"]);
      expect(audits[1]!.after).toMatchObject({ reason: "Salah nominal" });

      const again = await rejection(reverseStaffJournal(entry.id, "Lagi", staff.id, tx));
      expect(again).toBeInstanceOf(ActionError);
      expect(again.message).toBe(MANUAL_JOURNAL_MESSAGES.alreadyReversed);
      expect((await rejection(reverseStaffJournal(reversal.id, "Balik pembalik", staff.id, tx))).message).toBe(MANUAL_JOURNAL_MESSAGES.notManual);
      expect((await rejection(reverseStaffJournal(entry.id, "  ", staff.id, tx))).message).toBe(MANUAL_JOURNAL_MESSAGES.reasonRequired);
    });
  });

  test("a reversal of a journal in a closed month is dated the first day of the first open month (D-23)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const entry = await postManualJournal(TOPUP, fakeAttachment(), staff.id, tx, IN_JANUARY);
      await closeDirectly(tx, "2027-01-01", staff.id);
      const reversal = await reverseStaffJournal(entry.id, "Ternyata top-up Februari", staff.id, tx);
      await checkDeferred(tx);
      expect(reversal.entryDate).toBe("2027-02-01");
    });
  });
});

const OCTOBER_TOPUP = { ...TOPUP, entryDate: "2026-10-15" };

describe("period close and reopen (plan §7, D-22, D-23; from October 2026, S5)", () => {
  test("close: stamped and audited; afterwards nothing can be posted into the month", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await postPendingContributionForTest(tx, staff.id);
      const closed = await closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER);
      expect(closed).toMatchObject({ status: "closed", closedByStaffUserId: staff.id, closeOverrideReason: null });
      expect((await auditActions(tx, "fiscal_period", "2026-10-01")).map((row) => row.action)).toEqual(["close"]);

      const error = await rejection(postManualJournal({ ...OCTOBER_TOPUP, entryDate: "2026-10-31" }, fakeAttachment(), staff.id, tx, IN_DECEMBER));
      expect(error.message).toBe(MANUAL_JOURNAL_MESSAGES.closedMonth);
      // The database refuses too, whatever the app checks (0049 period lock).
      const direct = await rejection(insertStaffJournal(tx, { kind: "manual", entryDate: "2026-10-20", description: "Langsung", lines: [{ accountCode: "1-1603", debit: 1, credit: 0 }, { accountCode: "1-1201", debit: 0, credit: 1 }], file: null, actorStaffUserId: staff.id }));
      expect(String((direct.cause as Error | undefined)?.message ?? direct.message)).toMatch(/accounting period 2026-10 is closed/);
    });
  });

  test("months close in order from October 2026: November before October is refused; a month that has not ended is not closable; December is an ordinary month", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await postPendingContributionForTest(tx, staff.id);
      expect((await rejection(closePeriod("2026-09-01", null, staff.id, tx, IN_DECEMBER))).message).toBe(PERIOD_MESSAGES.beforeBooks);
      expect((await rejection(closePeriod("2026-12-01", null, staff.id, tx, IN_DECEMBER))).message).toBe(PERIOD_MESSAGES.notEnded);
      expect((await rejection(closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER))).message).toBe(PERIOD_MESSAGES.earlierOpen("Oktober 2026"));
      await closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER);
      await closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER);
      expect((await rejection(closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER))).message).toBe(PERIOD_MESSAGES.alreadyClosed);
      // December 2026 is no trial month any more: it closes after November (0068 dropped the CHECK).
      const december = await closePeriod("2026-12-01", null, staff.id, tx, IN_JANUARY);
      expect(december.status).toBe("closed");
    });
  });

  test("open posting issues block a close unless a written reason is given; issues dated before the books never count", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await postPendingContributionForTest(tx, staff.id);
      await tx.insert(postingIssues).values({ sourceType: "business_expense", sourceId: randomUUID(), sourceEvent: "paid", sourceDate: "2026-09-25", issueCode: "unmapped_expense_category" });
      await tx.insert(postingIssues).values({ sourceType: "business_expense", sourceId: randomUUID(), sourceEvent: "paid", sourceDate: "2026-10-10", issueCode: "unmapped_expense_category" });

      const october = (await listPeriods(tx, IN_DECEMBER)).find((row) => row.month === "2026-10-01");
      expect(october?.openIssueCount).toBe(1);
      const refused = await rejection(closePeriod("2026-10-01", "   ", staff.id, tx, IN_DECEMBER));
      expect(refused).toBeInstanceOf(FieldError);
      expect(refused.message).toBe(PERIOD_MESSAGES.overrideRequired);

      const closed = await closePeriod("2026-10-01", "Kategori baru dipetakan November", staff.id, tx, IN_DECEMBER);
      expect(closed.closeOverrideReason).toBe("Kategori baru dipetakan November");
      const [audit] = await auditActions(tx, "fiscal_period", "2026-10-01");
      expect(audit?.after).toMatchObject({ openIssueCount: 1 });
    });
  });

  test("reopen: only a closed month, only with a written reason, audited; the override is cleared", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await postPendingContributionForTest(tx, staff.id);
      expect((await rejection(reopenPeriod("2026-10-01", "Koreksi", staff.id, tx))).message).toBe(PERIOD_MESSAGES.notClosed);
      await tx.insert(postingIssues).values({ sourceType: "business_expense", sourceId: randomUUID(), sourceEvent: "paid", sourceDate: "2026-10-10", issueCode: "unmapped_expense_category" });
      await closePeriod("2026-10-01", "Menyusul", staff.id, tx, IN_DECEMBER);

      const noReason = await rejection(reopenPeriod("2026-10-01", "  ", staff.id, tx, IN_DECEMBER));
      expect(noReason).toBeInstanceOf(FieldError);
      expect(noReason.message).toBe(PERIOD_MESSAGES.reopenReasonRequired);

      const reopened = await reopenPeriod("2026-10-01", "Biaya listrik Oktober terlewat", staff.id, tx, new Date("2026-12-09T05:00:00Z"));
      expect(reopened).toMatchObject({ status: "open", reopenedReason: "Biaya listrik Oktober terlewat", reopenedByStaffUserId: staff.id, closeOverrideReason: null });
      const audits = await auditActions(tx, "fiscal_period", "2026-10-01");
      expect(audits.map((row) => row.action)).toEqual(["close", "reopen"]);
      // Open again: a journal into October posts.
      await postManualJournal({ ...OCTOBER_TOPUP, entryDate: "2026-10-31" }, fakeAttachment(), staff.id, tx, IN_DECEMBER);
    });
  });

  test("months reopen newest first: October cannot reopen while November is closed (no open gap inside the closed run)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await postPendingContributionForTest(tx, staff.id);
      await closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER);
      await closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER);
      expect((await rejection(reopenPeriod("2026-10-01", "Koreksi Oktober", staff.id, tx, IN_DECEMBER))).message).toBe(PERIOD_MESSAGES.laterClosed("November 2026"));
      await reopenPeriod("2026-11-01", "Koreksi November", staff.id, tx, IN_DECEMBER);
      await reopenPeriod("2026-10-01", "Koreksi Oktober", staff.id, tx, IN_DECEMBER);
    });
  });

  test("the list starts in October 2026: no trial month, no target date for October and November (A4), 10 Jan 2027 for December", async () => {
    await withRollback(async (tx) => {
      await postPendingContributionForTest(tx);
      const rows = await listPeriods(tx, IN_JANUARY);
      expect(rows.map((row) => row.month)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01"]);
      expect(rows.map((row) => [row.month, row.deadline, row.overdue])).toEqual([
        ["2026-10-01", null, false],
        ["2026-11-01", null, false],
        ["2026-12-01", "2027-01-10", true],
        ["2027-01-01", "2027-02-10", false],
      ]);
      expect(rows.find((row) => row.month === "2026-10-01")).toMatchObject({ closeRefusal: null, closesYear: false });
      expect(rows.find((row) => row.month === "2026-12-01")).toMatchObject({ closeRefusal: PERIOD_MESSAGES.earlierOpen("Oktober 2026"), closesYear: true });
    });
  });

  test("the PPh final rate end (D-20) is a warning, never a block", async () => {
    await withRollback(async (tx) => {
      await postPendingContributionForTest(tx);
      const january = (await listPeriods(tx, IN_MARCH)).find((row) => row.month === "2027-01-01");
      expect(january?.warnings).toEqual(["Tarif PPh final berakhir, periksa pengaturan pajak."]);
      // October 2026 uses the 2026-10-01 row (0066), in force through 31 Dec 2026: no warning.
      const october = (await listPeriods(tx, IN_MARCH)).find((row) => row.month === "2026-10-01");
      expect(october?.warnings).toEqual([]);
      expect(october?.closeRefusal).toBeNull();
    });
  });
});

/** Answers confirming every contribution item (the debit proposals, S6) at its proposed amount. */
function confirmAll(proposals: OpeningProposal[]) {
  return contributionItems(proposals).map((proposal) => ({ key: proposal.key, confirmed: true, amount: String(proposal.amount), proposedAmount: proposal.amount }));
}

// Kas held before 1 Oct 2026 (a typed line: debit only, with a description; never a bank account,
// Bank Ammari was opened 9 Oct).
const BANK_LINE = { accountCode: "1-1101", debit: "25.000.000", credit: "", memo: "Uang tunai 30/9" };
const NOTE = "Hitung kas dan stok 30 September 2026";
/** Before the books start: what the 1 Oct contribution proposes (as of the end of 30 Sep 2026). */
const IN_SEPTEMBER = new Date("2026-09-20T05:00:00Z");

describe("opening balances (D-22, plan §5.4; the 1 Oct in-kind contribution since 0068)", () => {
  test("proposals as of 30 Sep 2026: an accessory stock value and a DP paid before anything arrived (advance, by supplier)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const before = new Map((await proposeOpeningBalances(tx)).map((proposal) => [proposal.key, proposal.amount]));

      const accessory = await insertAccessory(tx);
      await tx.insert(accessoryMovements).values({ accessoryId: accessory.id, qty: 100, valueAmount: 150_000, type: "adjustment", refType: "manual", reason: "recount", createdAt: IN_SEPTEMBER });
      const [vendor] = await tx.insert(suppliers).values({ name: `Uji Saldo Awal ${randomUUID().slice(0, 8)}` }).returning();
      const [purchase] = await tx.insert(purchases).values({ purchaseNo: `PO-SA-${randomUUID().slice(0, 8)}`, supplierId: vendor!.id, orderedAt: "2026-09-10", createdByStaffUserId: staff.id }).returning();
      const proofId = randomUUID();
      await tx.insert(privateFiles).values({
        id: proofId,
        purpose: "payment_proof",
        storageKey: `test/payment_proof/${proofId}.jpg`,
        contentType: "image/jpeg",
        byteSize: 1,
        sha256: "c".repeat(64),
        originalFilename: "bukti.jpg",
        originalContentType: "image/jpeg",
        originalByteSize: 1,
        originalSha256: "c".repeat(64),
        uploadedByStaffUserId: staff.id,
      });
      await tx.insert(supplierPayments).values({
        paymentNo: `BYR-SA-${randomUUID().slice(0, 8)}`,
        targetType: "purchase",
        purchaseId: purchase!.id,
        supplierId: vendor!.id,
        supplierName: vendor!.name,
        paidAt: "2026-09-12",
        amount: 2_000_000,
        method: "transfer",
        paidFrom: "owner_personal",
        paidFromSetAt: IN_SEPTEMBER,
        paidFromSetByStaffUserId: staff.id,
        proofFileId: proofId,
        recordedByStaffUserId: staff.id,
      });

      const after = await proposeOpeningBalances(tx);
      const accessoryProposal = after.find((proposal) => proposal.key === "inventory.accessory");
      expect(accessoryProposal).toMatchObject({ accountCode: "1-1502" });
      expect(accessoryProposal!.amount - (before.get("inventory.accessory") ?? 0)).toBe(150_000);
      const advance = after.find((proposal) => proposal.key === `prepaid.purchase_advance:${vendor!.id}`);
      expect(advance).toMatchObject({ accountCode: "1-1601", amount: 2_000_000, supplierId: vendor!.id });
      // D-14: every system proposal is a balance-sheet account (assets 1-, liabilities 2-), never an expense.
      for (const proposal of after) expect(proposal.accountCode).toMatch(/^[12]-/);
    });
  });

  test("a paid web order not yet shipped by the cut-over is customer money held (2-1201), never revenue", async () => {
    await withRollback(async (tx) => {
      const before = (await proposeOpeningBalances(tx)).find((proposal) => proposal.key === "liability.customer_deposit")?.amount ?? 0;
      await insertOrder(tx, { ...checkoutOrderValues(), status: "to_ship", paymentStatus: "paid", paidAt: new Date("2026-09-28T03:00:00Z"), subtotalAmount: 259_000 });
      const deposit = (await proposeOpeningBalances(tx)).find((proposal) => proposal.key === "liability.customer_deposit");
      expect(deposit?.accountCode).toBe("2-1201");
      expect(deposit!.amount - before).toBe(-259_000);
    });
  });

  test("a paid web order cancelled before the cut-over owes what was not yet refunded by then (2-1202, refund dated as W4 dates it)", async () => {
    await withRollback(async (tx) => {
      const before = (await proposeOpeningBalances(tx)).find((proposal) => proposal.key === "liability.customer_refund")?.amount ?? 0;
      const order = await insertOrder(tx, {
        ...checkoutOrderValues(),
        status: "cancelled",
        paymentStatus: "partially_refunded",
        paidAt: new Date("2026-09-20T03:00:00Z"),
        cancelledAt: new Date("2026-09-21T03:00:00Z"),
        subtotalAmount: 300_000,
      });
      // The gateway's partial refund (100.000) arrived on 22 Sep: 200.000 is still owed at the books start.
      await tx.insert(payments).values({
        orderId: order.id,
        provider: "midtrans",
        providerOrderId: `T-${randomUUID()}`,
        attempt: 1,
        grossAmount: 300_000,
        status: "partially_refunded",
        paidAt: new Date("2026-09-20T03:00:00Z"),
        refundedAmount: 100_000,
        updatedAt: new Date("2026-09-22T03:00:00Z"),
      });
      const refund = (await proposeOpeningBalances(tx)).find((proposal) => proposal.key === "liability.customer_refund");
      expect(refund?.accountCode).toBe("2-1202");
      expect(refund!.amount - before).toBe(-200_000);
    });
  });

  test("posting: only from 1 Oct 2026, dated 1 Oct (0068); every item confirmed; credited to 3-1001 Modal pemilik, never 3-9001; one active opening; audited", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const proposals = contributionItems(await proposeOpeningBalances(tx));
      const input = { proposals: confirmAll(proposals), lines: [BANK_LINE], note: NOTE };

      expect((await rejection(postOpeningBalance(input, fakeAttachment(), staff.id, tx, new Date("2026-09-30T10:00:00Z")))).message).toBe(OPENING_BALANCE_MESSAGES.tooEarly);
      if (proposals.length > 0) {
        const unconfirmed = await rejection(postOpeningBalance({ ...input, proposals: input.proposals.map((answer, index) => (index === 0 ? { ...answer, confirmed: false } : answer)) }, fakeAttachment(), staff.id, tx, IN_OCTOBER));
        expect(unconfirmed.message).toBe(OPENING_BALANCE_MESSAGES.unconfirmed);
      }
      const stale = await rejection(postOpeningBalance({ ...input, proposals: [...input.proposals, { key: "inventory.unknown", confirmed: true, amount: "1", proposedAmount: 1 }] }, fakeAttachment(), staff.id, tx, IN_OCTOBER));
      expect(stale.message).toBe(OPENING_BALANCE_MESSAGES.proposalChanged);

      const entry = await postOpeningBalance(input, fakeAttachment(), staff.id, tx, IN_OCTOBER);
      await checkDeferred(tx);
      expect(entry).toMatchObject({ kind: "opening", entryDate: "2026-10-01", description: "Setoran modal barang 1 Oktober 2026" });
      const sides = await sidesOf(tx, entry.id);
      expect(sides).toContain("Dr 1-1101 25000000");
      expect(sides.filter((side) => side.includes(" 3-9001 "))).toHaveLength(0);
      expect(sides.filter((side) => side.startsWith("Cr ")).map((side) => side.split(" ")[1])).toEqual(["3-1001"]);
      expect((await getActiveOpening(tx))?.id).toBe(entry.id);
      expect((await auditActions(tx, "journal_entry", entry.id)).map((row) => row.action)).toEqual(["create_opening"]);

      expect((await rejection(postOpeningBalance(input, fakeAttachment(), staff.id, tx, IN_OCTOBER))).message).toBe(OPENING_BALANCE_MESSAGES.alreadyPosted);
    });
  });

  test("a wrong opening is reversed and entered again, but never while October 2026 is closed", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const input = { proposals: confirmAll(await proposeOpeningBalances(tx)), lines: [BANK_LINE], note: NOTE };
      const first = await postOpeningBalance(input, fakeAttachment(), staff.id, tx, IN_OCTOBER);
      await closeDirectly(tx, "2026-10-01", staff.id);
      expect((await rejection(reverseStaffJournal(first.id, "Saldo kas salah", staff.id, tx))).message).toBe(OPENING_MESSAGES.firstMonthClosed("Oktober 2026"));
      await tx.update(fiscalPeriods).set({ status: "open", reopenedAt: new Date(), reopenedByStaffUserId: staff.id, reopenedReason: "Koreksi saldo awal" }).where(eq(fiscalPeriods.month, "2026-10-01"));

      const reversal = await reverseStaffJournal(first.id, "Saldo kas salah", staff.id, tx);
      expect(reversal.entryDate).toBe("2026-10-01");
      const second = await postOpeningBalance({ ...input, lines: [{ ...BANK_LINE, debit: "24.500.000" }] }, fakeAttachment(), staff.id, tx, IN_OCTOBER);
      await checkDeferred(tx);
      expect((await getActiveOpening(tx))?.id).toBe(second.id);
    });
  });

  test("a proposal whose amount changed since the page was opened is refused, never silently confirmed", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const accessory = await insertAccessory(tx);
      await tx.insert(accessoryMovements).values({ accessoryId: accessory.id, qty: 10, valueAmount: 40_000, type: "adjustment", refType: "manual", reason: "recount", createdAt: IN_SEPTEMBER });
      const shown = confirmAll(await proposeOpeningBalances(tx));
      // A (back-dated) stock movement lands between opening the page and pressing "Bukukan".
      await tx.insert(accessoryMovements).values({ accessoryId: accessory.id, qty: 5, valueAmount: 20_000, type: "adjustment", refType: "manual", reason: "recount", createdAt: IN_SEPTEMBER });
      const error = await rejection(postOpeningBalance({ proposals: shown, lines: [BANK_LINE], note: NOTE }, fakeAttachment(), staff.id, tx, IN_OCTOBER));
      expect(error.message).toBe(OPENING_BALANCE_MESSAGES.proposalChanged);
    });
  });

  test("buildOpeningLines: corrected amounts used, zero lines dropped, typed debits added, the total credited to 3-1001", () => {
    const info = (type: "asset" | "expense" | "liability" | "equity", normalBalance: "debit" | "credit" = "debit") => ({ isActive: true, isHeader: false, type, normalBalance });
    const accounts = new Map([
      ["1-1101", info("asset")],
      ["1-1201", info("asset")],
      ["1-1501", info("asset")],
      ["1-2102", info("asset")],
      ["1-2192", info("asset", "credit")],
      ["2-1101", info("liability", "credit")],
      ["6-2901", info("expense")],
    ]);
    const items: OpeningProposal[] = [
      { key: "inventory.fabric", accountCode: "1-1501", accountName: "Persediaan bahan kain", label: "Persediaan kain", basis: "", amount: 4_000_000, supplierId: null, count: 2, legacyCount: 1, links: [] },
      { key: "inventory.defect", accountCode: "1-1506", accountName: "Cacat", label: "Cacat", basis: "", amount: 10_000, supplierId: null, count: 1, legacyCount: 0, links: [] },
    ];
    const answers = [
      { key: "inventory.fabric", confirmed: true, amount: "3.900.000", proposedAmount: 4_000_000 },
      { key: "inventory.defect", confirmed: true, amount: "0", proposedAmount: 10_000 },
    ];
    const typed = [
      { accountCode: "1-2102", debit: "600.000", credit: "", memo: "Laptop kantor" },
      { accountCode: "6-2901", debit: "50.000", credit: "", memo: "Gunting kecil" },
    ];
    const result = buildOpeningLines(items, { proposals: answers, lines: typed, note: NOTE }, accounts, "3-1001");
    expect(result.lines.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
      ["1-1501", 3_900_000, 0],
      ["1-2102", 600_000, 0],
      ["6-2901", 50_000, 0],
      ["3-1001", 0, 4_550_000],
    ]);
    expect(result.contributionTotal).toBe(4_550_000);
    // Never a bank account, a contra account or a liability; never a credit line.
    for (const code of ["1-1201", "1-2192", "2-1101"]) {
      expect(() => buildOpeningLines(items, { proposals: answers, lines: [{ accountCode: code, debit: "1", credit: "", memo: "Coba" }], note: NOTE }, accounts, "3-1001")).toThrow(OPENING_BALANCE_MESSAGES.typedAccountNotAllowed);
    }
    expect(() => buildOpeningLines(items, { proposals: answers, lines: [{ accountCode: "1-1101", debit: "", credit: "5", memo: "Kas" }], note: NOTE }, accounts, "3-1001")).toThrow(OPENING_BALANCE_MESSAGES.typedDebitOnly);
    expect(() => buildOpeningLines(items, { proposals: answers, lines: [{ accountCode: "1-1101", debit: "5", credit: "", memo: "ab" }], note: NOTE }, accounts, "3-1001")).toThrow(OPENING_BALANCE_MESSAGES.typedMemoRequired);
    expect(() => buildOpeningLines(items, { proposals: answers, lines: [], note: "ab" }, accounts, "3-1001")).toThrow(OPENING_BALANCE_MESSAGES.noteRequired);
    expect(() => buildOpeningLines(items, { proposals: answers.slice(0, 1), lines: [], note: NOTE }, accounts, "3-1001")).toThrow(OPENING_BALANCE_MESSAGES.proposalChanged);
  });
});

describe("one set of books from 1 Oct 2026 (D-22, books.ts, S5)", () => {
  test("the 1 Oct in-kind contribution is an October movement, the opening balance is zero; December carries on into 2027", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const journal = (entryDate: string, kind: "manual" | "opening", lines: [string, number, number][]) =>
        insertStaffJournal(tx, { kind, entryDate, description: "Uji", lines: lines.map(([accountCode, debit, credit]) => ({ accountCode, debit, credit })), file: null, actorStaffUserId: staff.id });
      // The contribution (Kas held before the start, 10.000.000), an October top-up of 1.000.000, a
      // December one of 500.000 (no trial month: December is an ordinary month of the books).
      await journal("2026-10-01", "opening", [["1-1101", 10_000_000, 0], ["3-1001", 0, 10_000_000]]);
      await journal("2026-10-05", "manual", [["1-1603", 1_000_000, 0], ["1-1101", 0, 1_000_000]]);
      await journal("2026-12-10", "manual", [["1-1603", 500_000, 0], ["1-1101", 0, 500_000]]);
      await checkDeferred(tx);

      const october = await getTrialBalance({ from: "2026-10-01", to: "2026-10-31" }, tx);
      expect(october.range).toMatchObject({ segment: "official", segmentStart: "2026-10-01", adjusted: false });
      expect(october.rows.find((row) => row.code === "1-1101")).toMatchObject({ openingDebit: 0, debit: 10_000_000, credit: 1_000_000, closingDebit: 9_000_000 });
      expect(october.rows.find((row) => row.code === "3-1001")).toMatchObject({ openingCredit: 0, credit: 10_000_000, closingCredit: 10_000_000 });
      expect(october.balanced).toBe(true);

      const december = await getTrialBalance({ from: "2026-12-01", to: "2026-12-31" }, tx);
      expect(december.range.segment).toBe("official");
      expect(december.rows.find((row) => row.code === "1-1101")).toMatchObject({ openingDebit: 9_000_000, credit: 500_000, closingDebit: 8_500_000 });
      const january = await getTrialBalance({ from: "2027-01-01", to: "2027-01-31" }, tx);
      expect(january.rows.find((row) => row.code === "1-1101")).toMatchObject({ openingDebit: 8_500_000, closingDebit: 8_500_000 });

      // A range reaching back before the books starts at 1 Oct 2026.
      const crossing = await getTrialBalance({ from: "2026-09-15", to: "2026-10-31" }, tx);
      expect(crossing.range).toMatchObject({ from: "2026-10-01", adjusted: true });
      expect(crossing.rows.find((row) => row.code === "1-1101")).toMatchObject({ openingDebit: 0, closingDebit: 9_000_000 });

      const ledger = await getLedger(parseLedgerFilters({ account: "1-1101", from: "2026-10-01", to: "2026-10-31" }, "2026-10-20"), undefined, undefined, tx);
      expect(ledger?.openingBalance).toBe(0);
      expect(ledger?.rows.map((row) => [row.entryDate, row.debit, row.credit, row.balance])).toEqual([
        ["2026-10-01", 10_000_000, 0, 10_000_000],
        ["2026-10-05", 0, 1_000_000, 9_000_000],
      ]);
    });
  });
});
