import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { journalEntries, taxSettings } from "@ammari/db/schema";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { insertStaffJournal } from "./manual-journals";
import { proposePphFinalFor } from "./period-close-postings";
import { PERIOD_MESSAGES } from "./period-rules";
import { closePeriod, listPeriods } from "./periods";
import { cashFlowNonCashNotes, statementNotes } from "./statement-content";
import { getBalanceSheet, getIncomeStatement } from "./statements";
import { trialBalanceNotes } from "./trial-balance-content";
import { postPendingContributionForTest } from "./testing/pre-october";

// Release B of the books-from-October plan (docs/plans/books-from-october.md §4.6, S5) against ammari_test,
// whose books start is 2026-10-01 after migration 0068:
//   - October and November 2026 close in order (November before October is refused);
//   - PPh final for October and November uses the 2026-10-01 tax row (0066), with the Rp500 juta exemption
//     counted per tax year from 1 January (Q-4), never from the books start;
//   - closing December 2026 posts the 2026 year-end closing: 2026 is a short first book year (Q-7).
// Every test rolls back.

/** 8 Dec 2026 (Jakarta): October and November have ended. */
const IN_DECEMBER = new Date("2026-12-08T05:00:00Z");
/** 8 Jan 2027 (Jakarta): December 2026 has ended. */
const IN_JANUARY = new Date("2027-01-08T05:00:00Z");

type Line = [code: string, debit: number, credit: number];

async function journal(tx: TestTx, staffId: string, entryDate: string, lines: Line[]) {
  await insertStaffJournal(tx, {
    kind: "manual",
    entryDate,
    description: "Uji buku Oktober",
    lines: lines.map(([accountCode, debit, credit]) => ({ accountCode, debit, credit })),
    file: null,
    actorStaffUserId: staffId,
  });
}

async function closeJournals(tx: TestTx, sourceType: "tax" | "year_close") {
  return tx
    .select({ entryDate: journalEntries.entryDate, sourceId: journalEntries.sourceId, sourceEvent: journalEntries.sourceEvent, kind: journalEntries.kind })
    .from(journalEntries)
    .where(eq(journalEntries.sourceType, sourceType))
    .orderBy(asc(journalEntries.entryNo));
}

async function balance(tx: TestTx, code: string, through: string) {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(l.debit - l.credit), 0)::bigint as net from journal_lines l join journal_entries e on e.id = l.entry_id
    where l.account_code = ${code} and e.entry_date <= ${through}
  `)) as unknown as { net: string }[];
  return Number(row?.net ?? 0);
}

const JUTA = 1_000_000;

describe("close order from October 2026", () => {
  test("October, then November; November before October is refused", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      // ammari_test may hold rows from before 1 Oct: October then waits for the contribution (S6).
      await postPendingContributionForTest(tx, staff.id);
      const listed = await listPeriods(tx, IN_DECEMBER);
      expect(listed.map((row) => [row.month, row.closeRefusal])).toEqual([
        ["2026-10-01", null],
        ["2026-11-01", PERIOD_MESSAGES.earlierOpen("Oktober 2026")],
        ["2026-12-01", PERIOD_MESSAGES.notEnded],
      ]);
      await expect(closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER)).rejects.toMatchObject({ message: PERIOD_MESSAGES.earlierOpen("Oktober 2026") });
      await closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER);
      await closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER);
      const after = await listPeriods(tx, IN_DECEMBER);
      expect(after.map((row) => [row.month, row.status])).toEqual([
        ["2026-10-01", "closed"],
        ["2026-11-01", "closed"],
        ["2026-12-01", "open"],
      ]);
    });
  });
});

describe("PPh final from the 2026-10-01 tax row, exemption counted from 1 January (Q-4)", () => {
  test("October uses the 2026-10-01 row; November's year-to-date includes October; the accrual posts at November's close", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      // ammari_test may hold rows from before 1 Oct: October then waits for the contribution (S6).
      await postPendingContributionForTest(tx, staff.id);
      await journal(tx, staff.id, "2026-10-10", [["1-1101", 300 * JUTA, 0], ["4-1105", 0, 300 * JUTA]]);
      await journal(tx, staff.id, "2026-11-10", [["1-1101", 300 * JUTA, 0], ["4-1105", 0, 300 * JUTA]]);

      const october = (await listPeriods(tx, IN_DECEMBER)).find((row) => row.month === "2026-10-01");
      expect(october?.pphFinal).toEqual({
        kind: "accrual",
        month: "2026-10-01",
        effectiveFrom: "2026-10-01",
        monthBase: 300 * JUTA,
        ytdBefore: 0,
        ytdAfter: 300 * JUTA,
        exemption: 500 * JUTA,
        taxable: 0,
        rateBps: 50,
        amount: 0,
      });
      expect(october?.warnings).toEqual([]);
      await closePeriod("2026-10-01", null, staff.id, tx, IN_DECEMBER);
      // Nothing above the exemption yet: no PPh journal (never a zero or negative one).
      expect(await closeJournals(tx, "tax")).toEqual([]);

      const november = await proposePphFinalFor("2026-11-01", tx);
      expect(november).toMatchObject({ kind: "accrual", effectiveFrom: "2026-10-01", ytdBefore: 300 * JUTA, monthBase: 300 * JUTA, taxable: 100 * JUTA, amount: 500_000 });
      await closePeriod("2026-11-01", null, staff.id, tx, IN_DECEMBER);
      expect(await closeJournals(tx, "tax")).toEqual([{ entryDate: "2026-11-30", sourceId: "pph_final", sourceEvent: "2026-11", kind: "system" }]);
      expect(await balance(tx, "9-1101", "2026-11-30")).toBe(500_000);
    });
  });

  test("the year starts on 1 January, never on the books start: a books start moved later still counts the earlier months of the year", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await journal(tx, staff.id, "2026-10-10", [["1-1101", 300 * JUTA, 0], ["4-1105", 0, 300 * JUTA]]);
      await journal(tx, staff.id, "2026-11-10", [["1-1101", 300 * JUTA, 0], ["4-1105", 0, 300 * JUTA]]);
      // The test user owns accounting_books (as the migrator does): pretend the books started in November.
      await tx.execute(sql`update accounting_books set books_start = '2026-11-01'`);
      expect(await proposePphFinalFor("2026-10-01", tx)).toBeNull();
      // The old clamp (max(1 Jan, books start)) would give ytdBefore 0 and no tax for November.
      expect(await proposePphFinalFor("2026-11-01", tx)).toMatchObject({ ytdBefore: 300 * JUTA, taxable: 100 * JUTA, amount: 500_000 });
    });
  });

  test("a new tax year starts again from zero on 1 January 2027", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await journal(tx, staff.id, "2026-11-10", [["1-1101", 600 * JUTA, 0], ["4-1105", 0, 600 * JUTA]]);
      await journal(tx, staff.id, "2027-01-10", [["1-1101", 100 * JUTA, 0], ["4-1105", 0, 100 * JUTA]]);
      await tx.insert(taxSettings).values({ effectiveFrom: "2027-01-01", taxpayerType: "individual", taxpayerLabel: "Ajeng, orang pribadi", npwpRegisteredYear: 2020, rateBps: 50, annualExemptionAmount: 500 * JUTA, rateValidUntil: null });
      expect(await proposePphFinalFor("2027-01-01", tx)).toMatchObject({ effectiveFrom: "2027-01-01", ytdBefore: 0, monthBase: 100 * JUTA, taxable: 0, amount: 0 });
    });
  });
});

describe("2026: a short first book year, October to December (Q-7)", () => {
  test("closing December 2026 posts year_close 2026: P&L into Saldo laba, Prive into Modal pemilik; Laba rugi Oct-Dec unchanged", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      // ammari_test may hold rows from before 1 Oct: October then waits for the contribution (S6).
      await postPendingContributionForTest(tx, staff.id);
      const capitalBefore = await balance(tx, "3-1001", "2026-12-31");
      await journal(tx, staff.id, "2026-10-12", [["1-1101", 1 * JUTA, 0], ["4-1105", 0, 1 * JUTA]]);
      await journal(tx, staff.id, "2026-11-20", [["6-2101", 300_000, 0], ["1-1101", 0, 300_000]]);
      await journal(tx, staff.id, "2026-12-05", [["3-1002", 100_000, 0], ["1-1101", 0, 100_000]]);

      const december = (await listPeriods(tx, IN_JANUARY)).find((row) => row.month === "2026-12-01");
      expect(december).toMatchObject({ closesYear: true, deadline: "2027-01-10" });
      await closePeriod("2026-10-01", null, staff.id, tx, IN_JANUARY);
      await closePeriod("2026-11-01", null, staff.id, tx, IN_JANUARY);
      await closePeriod("2026-12-01", null, staff.id, tx, IN_JANUARY);

      const [closing] = await tx.select().from(journalEntries).where(and(eq(journalEntries.kind, "closing"), eq(journalEntries.sourceType, "year_close")));
      expect(closing).toMatchObject({ sourceId: "2026", sourceEvent: "closing", entryDate: "2026-12-31" });
      for (const code of ["4-1105", "6-2101", "3-1002"]) expect(await balance(tx, code, "2026-12-31"), code).toBe(0);
      // Below the exemption: no PPh. Result 1.000.000 − 300.000 into Saldo laba; Prive 100.000 into Modal.
      expect(await balance(tx, "3-2001", "2026-12-31")).toBe(-700_000);
      expect(await balance(tx, "3-1001", "2026-12-31") - capitalBefore).toBe(100_000);
      const statement = await getIncomeStatement({ from: "2026-10-01", to: "2026-12-31" }, "total", tx);
      expect(statement.statement.figures.netIncome).toEqual([700_000]);
      // The Neraca of 31 Dec 2026 still balances after the close, with no unclosed result left.
      const sheet = await getBalanceSheet("2026-12-31", tx);
      expect(sheet.statement.checks.every((check) => check.ok)).toBe(true);
    });
  });
});

describe("report texts: one set of books, no trial month", () => {
  const range = (from: string, to: string, adjusted = false) => ({ from, to, segmentStart: "2026-10-01", segment: "official" as const, adjusted, booksStart: "2026-10-01" });

  test("Neraca saldo notes name the books start and the zero opening, never a trial month", () => {
    expect(trialBalanceNotes(range("2026-10-01", "2026-10-31"))).toEqual(["Saldo awal per 30 Sep 2026 nol. Barang yang sudah ada sebelumnya dibukukan sebagai setoran modal barang pada 1 Okt 2026."]);
    expect(trialBalanceNotes(range("2026-12-01", "2026-12-31"))).toEqual([]);
    expect(trialBalanceNotes(range("2026-10-01", "2026-10-31", true))[0]).toBe("Periode dimulai 1 Okt 2026 karena pembukuan dimulai pada tanggal itu.");
    expect(trialBalanceNotes({ from: "2026-09-01", to: "2026-09-30", segmentStart: "2026-09-01", segment: "before", adjusted: false, booksStart: "2026-10-01" })).toEqual([
      "Pembukuan dimulai 1 Okt 2026; sebelum tanggal itu tidak ada jurnal.",
    ]);
  });

  test("Neraca: October's comparative is the zero opening of 30 Sep 2026; Arus kas lists the in-kind contribution as non-cash", async () => {
    await withRollback(async (tx) => {
      const notes = statementNotes(await getBalanceSheet("2026-10-31", tx));
      expect(notes).toContain("Saldo awal 30 Sep 2026: nol. Setoran modal barang 1 Okt 2026 adalah transaksi bulan pertama, tidak termasuk pembanding.");
      for (const note of notes) expect(note).not.toMatch(/uji coba|2027/i);
    });
    const [nonCash, ...rest] = cashFlowNonCashNotes({ ownerPaid: 0, priveReceipts: 0, inKindContribution: 4 * JUTA });
    expect(nonCash).toMatch(/^Transaksi nonkas \(tidak termasuk arus kas di atas\): setoran modal dalam bentuk barang Rp\s?4\.000\.000\.$/);
    expect(rest).toEqual([]);
  });
});
