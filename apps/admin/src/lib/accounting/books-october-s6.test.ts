import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fabrics, journalEntries, journalLines, recordAttachments } from "@ammari/db/schema";
import { ATTACHMENT_MESSAGES, DEFAULT_CONTRIBUTION_DESCRIPTION } from "@/lib/attachments/rules";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { dropScratchDatabase, openMigratedScratchDatabase, recreateScratchDatabase } from "@ammari/db/test-scratch";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import type { Database } from "@/lib/db";
import { ActionError, FieldError } from "@/lib/errors";
import { recordFabricPurchase, voidFabricPurchase } from "@/lib/inventory/fabric-stock";
import { insertStaffJournal, reverseStaffJournal } from "./manual-journals";
import { getMonthReviews } from "./month-review";
import {
  contributionItems,
  getActiveOpening,
  isContributionPending,
  OPENING_BALANCE_MESSAGES,
  postOpeningBalance,
  proposeOpeningBalances,
  type OpeningProposal,
} from "./opening-balance";
import { PERIOD_MESSAGES } from "./period-rules";
import { contributionFileForTest } from "./testing/pre-october";
import { closePeriod, listPeriods } from "./periods";

// docs/plans/books-from-october.md §5, §7.3, session S6, against ammari_test: the Saldo awal page's
// pre-October contribution proposal ("Setoran modal barang 1 Oktober 2026", Q-3), its post action
// (kind = 'opening', dated 2026-10-01, every credit on 3-1001 Modal pemilik), the one-active-opening
// rule, October's close blocker while the proposal is non-empty and unposted, and the October/November
// review panel's figures. Every ammari_test test rolls back and asserts per row it adds (ammari_test may
// hold rows left by other suites, a pre-October legacy purchase among them); "a clean fixture" is a
// freshly migrated scratch database of its own (ammari_scratch_books_s6), dropped afterwards.

const SCRATCH_DATABASE = "ammari_scratch_books_s6";
let scratch: Awaited<ReturnType<typeof openMigratedScratchDatabase>> | undefined;

beforeAll(async () => {
  await recreateScratchDatabase(SCRATCH_DATABASE);
  scratch = await openMigratedScratchDatabase(SCRATCH_DATABASE);
}, 120_000);

afterAll(async () => {
  await scratch?.end();
  await dropScratchDatabase(SCRATCH_DATABASE);
});

const clean = () => scratch!.db as unknown as Database;

/** 8 Dec 2026 (Jakarta): October and November have ended. */
const IN_DECEMBER = new Date("2026-12-08T05:00:00Z");
const NOTE = "Hitung stok 30 September 2026 oleh pemilik";

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error as Error,
  );
}

async function checkDeferred(tx: TestTx) {
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
}

async function sidesOf(tx: TestTx, entryId: string): Promise<string[]> {
  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entryId)).orderBy(asc(journalLines.lineNo));
  return lines.map((line) => (line.debit > 0 ? `Dr ${line.accountCode} ${line.debit}` : `Cr ${line.accountCode} ${line.credit}`));
}

function confirmAll(proposals: readonly OpeningProposal[]) {
  return proposals.map((proposal) => ({ key: proposal.key, confirmed: true, amount: String(proposal.amount), proposedAmount: proposal.amount }));
}

async function legacyFabric(tx: TestTx, staffId: string, purchasedAt: string, totalAmountPaid: number) {
  const [fabric] = await tx.insert(fabrics).values({ name: `Uji Kain S6 ${randomUUID().slice(0, 8)}` }).returning();
  return recordFabricPurchase({ fabricId: fabric!.id, qty: 3, totalAmountPaid, purchasedAt, supplier: "Toko Lama" }, staffId, tx);
}

async function fabricItem(tx: TestTx) {
  return contributionItems(await proposeOpeningBalances(tx)).find((item) => item.key === "inventory.fabric") ?? null;
}

describe("the pre-October contribution proposal (Q-3)", () => {
  test("is empty on a clean fixture: nothing to post, nothing pending, October not blocked", async () => {
    const db = clean();
    expect(await proposeOpeningBalances(db)).toEqual([]);
    expect(await isContributionPending(db)).toBe(false);
    const october = (await listPeriods(db, IN_DECEMBER)).find((row) => row.month === "2026-10-01");
    expect(october?.closeRefusal).toBeNull();
    // With nothing before 1 Oct and no typed line there is nothing to post (refused before any write).
    const nothing = await rejection(postOpeningBalance({ proposals: [], lines: [], note: NOTE }, contributionFileForTest(), randomUUID(), db, IN_DECEMBER));
    expect(nothing.message).toBe(OPENING_BALANCE_MESSAGES.nothingToPost);
    expect(await getActiveOpening(db)).toBeNull();
  });

  test("lists a pre-October legacy purchase at cost on its purchase date; an October one and a voided one are not in it", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const before = await fabricItem(tx);
      // created_at is today (30 Nov): the purchase date decides, as the legacy rule dates it (Q-9).
      await legacyFabric(tx, staff.id, "2026-09-15", 300_000);
      await legacyFabric(tx, staff.id, "2026-10-05", 120_000);
      const voided = await legacyFabric(tx, staff.id, "2026-09-20", 80_000);
      await voidFabricPurchase(voided.id, staff.id, tx);

      const item = await fabricItem(tx);
      expect(item).toMatchObject({ accountCode: "1-1501", accountName: "Persediaan bahan kain" });
      expect(item!.amount - (before?.amount ?? 0)).toBe(300_000);
      expect(item!.legacyCount - (before?.legacyCount ?? 0)).toBe(2);
      expect(item!.links).toContainEqual({ label: "Pembelian lama kain", href: "/purchases/legacy?type=fabric" });
      expect(await isContributionPending(tx)).toBe(true);
    });
  });
});

describe("posting the contribution (kind = 'opening', 1 Oct 2026, Cr 3-1001)", () => {
  test("needs at least one attachment (S7): refused without a file; the file is the journal's attachment #1", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await legacyFabric(tx, staff.id, "2026-09-15", 300_000);
      const items = contributionItems(await proposeOpeningBalances(tx));
      const input = { proposals: confirmAll(items), lines: [], note: NOTE };

      const missing = await rejection(postOpeningBalance(input, null as unknown as StoredPrivateFile, staff.id, tx, IN_DECEMBER));
      expect(missing).toBeInstanceOf(FieldError);
      expect(missing.message).toBe(ATTACHMENT_MESSAGES.required);
      expect(await getActiveOpening(tx)).toBeNull();

      const file = contributionFileForTest();
      const entry = await postOpeningBalance(input, file, staff.id, tx, IN_DECEMBER);
      await checkDeferred(tx);
      const attachments = await tx.select().from(recordAttachments).where(eq(recordAttachments.journalEntryId, entry.id));
      expect(attachments.map((row) => ({ fileId: row.fileId, targetType: row.targetType, description: row.description }))).toEqual([
        { fileId: file.id, targetType: "journal_entry", description: DEFAULT_CONTRIBUTION_DESCRIPTION },
      ]);
      // Also the old column, so a rolled-back release still shows the file.
      expect(entry.attachmentFileId).toBe(file.id);
    });
  });

  test("balances, debits each item and typed line, and credits only 3-1001 Modal pemilik", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await legacyFabric(tx, staff.id, "2026-09-15", 300_000);
      const items = contributionItems(await proposeOpeningBalances(tx));
      const typed = [{ accountCode: "1-1101", debit: "500.000", credit: "", memo: "Uang tunai 30 September" }];

      expect((await rejection(postOpeningBalance({ proposals: confirmAll(items), lines: typed, note: " " }, contributionFileForTest(), staff.id, tx, IN_DECEMBER))).message).toBe(OPENING_BALANCE_MESSAGES.noteRequired);
      const bank = await rejection(postOpeningBalance({ proposals: confirmAll(items), lines: [{ accountCode: "1-1201", debit: "1", credit: "", memo: "Saldo bank" }], note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER));
      expect(bank).toBeInstanceOf(FieldError);
      expect(bank.message).toBe(OPENING_BALANCE_MESSAGES.typedAccountNotAllowed);
      const creditLine = await rejection(postOpeningBalance({ proposals: confirmAll(items), lines: [{ accountCode: "1-1101", debit: "", credit: "1.000", memo: "Kas" }], note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER));
      expect(creditLine.message).toBe(OPENING_BALANCE_MESSAGES.typedDebitOnly);
      const noMemo = await rejection(postOpeningBalance({ proposals: confirmAll(items), lines: [{ accountCode: "1-1101", debit: "1.000", credit: "", memo: "" }], note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER));
      expect(noMemo.message).toBe(OPENING_BALANCE_MESSAGES.typedMemoRequired);

      const entry = await postOpeningBalance({ proposals: confirmAll(items), lines: typed, note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER);
      await checkDeferred(tx);
      expect(entry).toMatchObject({ kind: "opening", entryDate: "2026-10-01", description: "Setoran modal barang 1 Oktober 2026" });
      const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entry.id));
      const debit = lines.reduce((total, line) => total + line.debit, 0);
      const credit = lines.reduce((total, line) => total + line.credit, 0);
      expect(debit).toBe(credit);
      expect(lines.filter((line) => line.credit > 0).map((line) => line.accountCode)).toEqual(["3-1001"]);
      expect(lines.filter((line) => line.debit > 0).every((line) => line.accountCode !== "3-1001" && line.accountCode !== "3-9001")).toBe(true);
      const sides = await sidesOf(tx, entry.id);
      expect(sides).toContain("Dr 1-1101 500000");
      expect(sides).toContain(`Cr 3-1001 ${debit}`);
      expect(lines.find((line) => line.accountCode === "3-1001")?.memo).toBe(NOTE);
      expect(await isContributionPending(tx)).toBe(false);
    });
  });

  test("a second active contribution is refused, by the app and by journal_entries_one_active_opening", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const typed = [{ accountCode: "1-1101", debit: "250.000", credit: "", memo: "Uang tunai 30 September" }];
      const first = await postOpeningBalance({ proposals: confirmAll(contributionItems(await proposeOpeningBalances(tx))), lines: typed, note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER);
      const again = await rejection(postOpeningBalance({ proposals: confirmAll(contributionItems(await proposeOpeningBalances(tx))), lines: typed, note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER));
      expect(again).toBeInstanceOf(ActionError);
      expect(again.message).toBe(OPENING_BALANCE_MESSAGES.alreadyPosted);

      // In a savepoint, so the refused insert does not abort the test's transaction.
      const direct = await rejection(
        tx.transaction((savepoint) => insertStaffJournal(savepoint as unknown as TestTx, {
          kind: "opening",
          entryDate: "2026-10-01",
          description: "Setoran kedua",
          lines: [
            { accountCode: "1-1101", debit: 1, credit: 0 },
            { accountCode: "3-1001", debit: 0, credit: 1 },
          ],
          file: null,
          actorStaffUserId: staff.id,
        })),
      );
      const cause = (direct.cause ?? direct) as { constraint_name?: string; message?: string };
      expect(cause.constraint_name ?? cause.message).toMatch(/journal_entries_one_active_opening/);
      const active = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.kind, "opening"), isNull(journalEntries.reversedByEntryId)));
      expect(active.map((row) => row.id)).toEqual([first.id]);
      expect((await getActiveOpening(tx))?.id).toBe(first.id);
    });
  });
});

describe("October's close waits for the contribution (§5 step 4, §7.3)", () => {
  test("blocked while the proposal is non-empty and unposted, closable once it is posted", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await legacyFabric(tx, staff.id, "2026-09-15", 300_000);

      const october = (await listPeriods(tx, IN_DECEMBER)).find((row) => row.month === "2026-10-01");
      expect(october?.closeRefusal).toBe(PERIOD_MESSAGES.contributionPending);
      const refused = await rejection(closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER));
      expect(refused).toBeInstanceOf(ActionError);
      expect(refused.message).toBe(PERIOD_MESSAGES.contributionPending);

      await postOpeningBalance({ proposals: confirmAll(contributionItems(await proposeOpeningBalances(tx))), lines: [], note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER);
      await checkDeferred(tx);
      expect((await listPeriods(tx, IN_DECEMBER)).find((row) => row.month === "2026-10-01")?.closeRefusal).toBeNull();
      const closed = await closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER);
      expect(closed.status).toBe("closed");
    });
  });

  test("a reversed contribution makes October wait again", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await legacyFabric(tx, staff.id, "2026-09-15", 300_000);
      const entry = await postOpeningBalance({ proposals: confirmAll(contributionItems(await proposeOpeningBalances(tx))), lines: [], note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER);
      expect(await isContributionPending(tx)).toBe(false);
      await reverseStaffJournal(entry.id, "Nilai stok salah", staff.id, tx);
      await checkDeferred(tx);
      expect(await isContributionPending(tx)).toBe(true);
      expect((await rejection(closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER))).message).toBe(PERIOD_MESSAGES.contributionPending);
    });
  });
});

describe("the October/November review panel (§7.3, warnings only)", () => {
  test("lists the contribution as October's blocker, legacy purchases without proof and backfilled Dibayar dari; never blocks November", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await legacyFabric(tx, staff.id, "2026-09-15", 300_000);
      const before = await getMonthReviews(tx, IN_DECEMBER);
      const legacyNovember = await legacyFabric(tx, staff.id, "2026-11-04", 90_000);
      // 0067's backfill shape: a funding row set by nobody ("Default, belum diperiksa").
      await tx.execute(sql`insert into legacy_purchase_funding (fabric_stock_movement_id, paid_from) values (${legacyNovember.id}::uuid, 'owner_personal')`);
      const reviews = await getMonthReviews(tx, IN_DECEMBER);

      expect(reviews.map((review) => review.month)).toEqual(["2026-10-01", "2026-11-01"]);
      const [october, november] = reviews;
      expect(october!.items.find((item) => item.key === "contribution")).toMatchObject({ level: "blocker" });
      expect(november!.items.find((item) => item.key === "contribution")).toBeUndefined();
      expect(november!.items.every((item) => item.level !== "blocker")).toBe(true);

      const count = (month: number, key: string) => reviews[month]!.items.find((item) => item.key === key)?.count ?? 0;
      const countBefore = (month: number, key: string) => before[month]!.items.find((item) => item.key === key)?.count ?? 0;
      expect(count(1, "legacy_without_proof") - countBefore(1, "legacy_without_proof")).toBe(1);
      expect(count(1, "paid_from_unreviewed") - countBefore(1, "paid_from_unreviewed")).toBe(1);
      expect(reviews[1]!.items.find((item) => item.key === "paid_from_unreviewed")?.links.map((link) => link.href)).toContain("/purchases/legacy");
      for (const review of reviews) {
        for (const key of ["issues", "gaps", "back_entry_expenses", "unpaid_documents", "manual_payments", "legacy_without_proof", "paid_from_unreviewed", "tiktok_payouts"]) {
          expect(review.items.map((item) => item.key)).toContain(key);
        }
      }
    });
  });

  test("lists nothing once October and November are closed", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      // Whatever ammari_test holds before 1 Oct, plus a Kas line so there is always something to post.
      const typed = [{ accountCode: "1-1101", debit: "100.000", credit: "", memo: "Uang tunai 30 September" }];
      await postOpeningBalance({ proposals: confirmAll(contributionItems(await proposeOpeningBalances(tx))), lines: typed, note: NOTE }, contributionFileForTest(), staff.id, tx, IN_DECEMBER);
      await checkDeferred(tx);
      await closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER);
      expect((await getMonthReviews(tx, IN_DECEMBER)).map((review) => review.month)).toEqual(["2026-11-01"]);
      await closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER);
      expect(await getMonthReviews(tx, IN_DECEMBER)).toEqual([]);
    });
  });
});
