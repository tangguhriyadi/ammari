import { describe, expect, test } from "vitest";
import { CHART_OF_ACCOUNTS, FUNDING_ACCOUNT_MAPPINGS } from "@ammari/db/accounting";
import { FieldError } from "@/lib/errors";
import {
  defaultManualJournalDate,
  findTemplate,
  MANUAL_JOURNAL_MESSAGES,
  MANUAL_JOURNAL_TEMPLATES,
  normalizeReversalReason,
  resolveManualJournalTemplates,
  validateManualJournal,
  type ManualJournalLineInput,
} from "./manual-journal-input";

// Manual journal validation (docs/plans/accounting.md §5, Session 4): every refusal is a field
// message before anything is stored; what passes is a balanced journal the database accepts.

const accounts = new Map(CHART_OF_ACCOUNTS.map((row) => [row.code, { isActive: true, isHeader: row.isHeader }]));
accounts.set("1-1209", { isActive: false, isHeader: false });
const TODAY = "2027-01-20";
/** accounting_books.books_start after migration 0068. */
const START = "2026-10-01";

function line(accountCode: string, debit = "", credit = "", memo = ""): ManualJournalLineInput {
  return { accountCode, debit, credit, memo };
}

function fieldOf(fn: () => unknown): { field: string; message: string } {
  try {
    fn();
  } catch (error) {
    if (error instanceof FieldError) return { field: error.field, message: error.message };
    throw error;
  }
  throw new Error("expected a FieldError");
}

const valid = { entryDate: "2027-01-15", description: "Top-up Saldo Biteship", lines: [line("1-1603", "1.500.000"), line("1-1201", "", "Rp 1.500.000", "Mutasi BCA 15/1")] };

describe("validateManualJournal", () => {
  test("a balanced two-line journal: amounts parsed as whole rupiah, memo kept, blank spare rows ignored", () => {
    const result = validateManualJournal({ ...valid, lines: [...valid.lines, line(""), line("")] }, { today: TODAY, booksStart: START, accounts });
    expect(result).toEqual({
      entryDate: "2027-01-15",
      description: "Top-up Saldo Biteship",
      lines: [
        { accountCode: "1-1603", debit: 1_500_000, credit: 0, memo: null },
        { accountCode: "1-1201", debit: 0, credit: 1_500_000, memo: "Mutasi BCA 15/1" },
      ],
    });
  });

  test("date: a real calendar day, from the books start (1 Oct 2026), not after the current month, not in a closed month", () => {
    expect(fieldOf(() => validateManualJournal({ ...valid, entryDate: "2027-02-30" }, { today: TODAY, booksStart: START, accounts }))).toEqual({ field: "entryDate", message: MANUAL_JOURNAL_MESSAGES.invalidDate });
    expect(fieldOf(() => validateManualJournal({ ...valid, entryDate: "2026-09-30" }, { today: TODAY, booksStart: START, accounts }))).toEqual({
      field: "entryDate",
      message: "Tanggal jurnal paling awal 1 Oktober 2026.",
    });
    const kas = { ...valid, lines: [line("1-1603", "1.500.000"), line("1-1101", "", "1.500.000")] };
    expect(validateManualJournal({ ...kas, entryDate: "2026-10-01" }, { today: TODAY, booksStart: START, accounts }).entryDate).toBe("2026-10-01");
    expect(fieldOf(() => validateManualJournal({ ...valid, entryDate: "2027-02-01" }, { today: TODAY, booksStart: START, accounts }))).toEqual({ field: "entryDate", message: MANUAL_JOURNAL_MESSAGES.futureMonth });
    // An accrual dated the last day of the current month is fine.
    expect(validateManualJournal({ ...valid, entryDate: "2027-01-31" }, { today: TODAY, booksStart: START, accounts }).entryDate).toBe("2027-01-31");
    // No practice month any more: in November 2026, December is a future month like any other.
    expect(validateManualJournal({ ...valid, entryDate: "2026-11-30" }, { today: "2026-11-26", booksStart: START, accounts }).entryDate).toBe("2026-11-30");
    expect(fieldOf(() => validateManualJournal({ ...valid, entryDate: "2026-12-01" }, { today: "2026-11-26", booksStart: START, accounts })).message).toBe(MANUAL_JOURNAL_MESSAGES.futureMonth);
    expect(defaultManualJournalDate("2026-11-26", START)).toBe("2026-11-26");
    expect(defaultManualJournalDate("2026-09-20", START)).toBe(START);
    expect(fieldOf(() => validateManualJournal(valid, { today: TODAY, booksStart: START, accounts, closedMonths: new Set(["2027-01-01"]) }))).toEqual({
      field: "entryDate",
      message: MANUAL_JOURNAL_MESSAGES.closedMonth,
    });
  });

  test("description required, at most 500 characters", () => {
    expect(fieldOf(() => validateManualJournal({ ...valid, description: "  " }, { today: TODAY, booksStart: START, accounts })).field).toBe("description");
    expect(fieldOf(() => validateManualJournal({ ...valid, description: "x".repeat(501) }, { today: TODAY, booksStart: START, accounts })).field).toBe("description");
  });

  test("lines: at least two; each a postable active account; exactly one side, whole rupiah", () => {
    expect(fieldOf(() => validateManualJournal({ ...valid, lines: [valid.lines[0]!] }, { today: TODAY, booksStart: START, accounts })).message).toBe(MANUAL_JOURNAL_MESSAGES.tooFewLines);
    expect(fieldOf(() => validateManualJournal({ ...valid, lines: [line("", "100"), line("1-1201", "", "100")] }, { today: TODAY, booksStart: START, accounts }))).toEqual({
      field: "lines.0.accountCode",
      message: MANUAL_JOURNAL_MESSAGES.accountRequired,
    });
    // A header, an inactive account and an unknown code are all refused.
    for (const code of ["1-1000", "1-1209", "1-9999"]) {
      expect(fieldOf(() => validateManualJournal({ ...valid, lines: [line(code, "100"), line("1-1201", "", "100")] }, { today: TODAY, booksStart: START, accounts })).field).toBe("lines.0.accountCode");
    }
    for (const [debit, credit] of [["100", "100"], ["", ""], ["1,5", ""], ["-100", ""], ["0", ""]]) {
      expect(fieldOf(() => validateManualJournal({ ...valid, lines: [line("1-1603", debit, credit), line("1-1201", "", "100")] }, { today: TODAY, booksStart: START, accounts })).field).toBe("lines.0.debit");
    }
  });

  test("debit total must equal credit total", () => {
    expect(fieldOf(() => validateManualJournal({ ...valid, lines: [line("1-1603", "1.500.000"), line("1-1201", "", "1.400.000")] }, { today: TODAY, booksStart: START, accounts }))).toEqual({
      field: "lines",
      message: MANUAL_JOURNAL_MESSAGES.unbalanced,
    });
  });

  test("a reversal reason is required and at most 300 characters", () => {
    expect(normalizeReversalReason("  Salah nominal  ")).toBe("Salah nominal");
    expect(fieldOf(() => normalizeReversalReason(" ")).field).toBe("reason");
    expect(fieldOf(() => normalizeReversalReason("x".repeat(301))).field).toBe("reason");
  });
});

describe("Bank Ammari opened on 9 Oct 2026 (Q-12)", () => {
  test("a line on 1-1201 dated before 9 Oct is refused on that line; from 9 Oct it is fine", () => {
    expect(fieldOf(() => validateManualJournal({ ...valid, entryDate: "2026-10-08" }, { today: TODAY, booksStart: START, accounts }))).toEqual({
      field: "lines.1.accountCode",
      message: MANUAL_JOURNAL_MESSAGES.bankNotOpened,
    });
    expect(validateManualJournal({ ...valid, entryDate: "2026-10-09" }, { today: TODAY, booksStart: START, accounts }).entryDate).toBe("2026-10-09");
  });
});

describe("templates (plan §5.5; books-from-october.md §5 step 6, S6)", () => {
  const bySystemKey = new Map(CHART_OF_ACCOUNTS.filter((row) => row.systemKey).map((row) => [row.systemKey as string, row.code]));
  const byMappingKey = new Map(FUNDING_ACCOUNT_MAPPINGS.map((row) => [row.mappingKey, row.accountCode]));
  const resolved = resolveManualJournalTemplates(MANUAL_JOURNAL_TEMPLATES, { bySystemKey, byMappingKey });
  const sides = (lines: readonly { accountCode: string; side: string }[]) => lines.map((entry) => `${entry.side === "debit" ? "Dr" : "Cr"} ${entry.accountCode}`);

  test("the templates: no 3-9001 closing any more; every line names a system account or a mapping key", () => {
    expect(MANUAL_JOURNAL_TEMPLATES.map((template) => template.key)).toEqual(["biteship_topup", "shopee_withdrawal", "tiktok_withdrawal", "marketplace_withdrawal_personal", "refund_via_midtrans"]);
    expect(resolved.map((template) => template.key)).toEqual(MANUAL_JOURNAL_TEMPLATES.map((template) => template.key));
    for (const template of resolved) {
      for (const lines of template.choice ? template.choice.options.map((option) => option.lines) : [template.lines!]) {
        expect(lines.map((entry) => entry.side).sort()).toEqual(["credit", "debit"]);
        expect(lines.every((entry) => entry.accountCode !== "3-9001")).toBe(true);
      }
    }
    expect(findTemplate("opening_equity_to_capital")).toBeNull();
    expect(findTemplate("nope")).toBeNull();
    expect(sides(resolved.find((template) => template.key === "refund_via_midtrans")!.lines!)).toEqual(["Dr 1-1201", "Cr 1-1301"]);
  });

  test("Top-up Saldo Biteship: one option per Dibayar dari source, the credit line from its paid_from mapping; Bank Ammari only from 9 Oct", () => {
    const topup = resolved.find((template) => template.key === "biteship_topup")!;
    expect(topup.lines).toBeNull();
    expect(topup.choice?.label).toBe("Dibayar dari");
    expect(topup.choice!.options.map((option) => [option.value, option.label, option.availableFrom, sides(option.lines)])).toEqual([
      ["bank", "Bank Ammari", "2026-10-09", ["Dr 1-1603", "Cr 1-1201"]],
      ["cash", "Kas", null, ["Dr 1-1603", "Cr 1-1101"]],
      ["owner_personal", "Dana pribadi pemilik (setoran modal)", null, ["Dr 1-1603", "Cr 3-1001"]],
    ]);
    // A mapping the accountant moved is followed, never the default code.
    const moved = resolveManualJournalTemplates(MANUAL_JOURNAL_TEMPLATES, { bySystemKey, byMappingKey: new Map([...byMappingKey, ["paid_from.cash", "1-1102"]]) });
    expect(sides(moved.find((template) => template.key === "biteship_topup")!.choice!.options[1]!.lines)).toEqual(["Dr 1-1603", "Cr 1-1102"]);
  });

  test("Penarikan saldo marketplace ke rekening pribadi: Dr 3-1002 Prive / Cr Saldo Penjual Shopee or TikTok (Q-2)", () => {
    const withdrawal = resolved.find((template) => template.key === "marketplace_withdrawal_personal")!;
    expect(withdrawal.label).toBe("Penarikan saldo marketplace ke rekening pribadi");
    expect(withdrawal.choice!.options.map((option) => [option.value, option.label, sides(option.lines)])).toEqual([
      ["shopee", "Saldo Penjual Shopee", ["Dr 3-1002", "Cr 1-1302"]],
      ["tiktok", "Saldo Penjual TikTok", ["Dr 3-1002", "Cr 1-1303"]],
    ]);
  });

  test("an option whose account cannot be resolved is left out, and a template with none left is dropped", () => {
    const partial = resolveManualJournalTemplates(MANUAL_JOURNAL_TEMPLATES, { bySystemKey, byMappingKey: new Map([["paid_from.cash", "1-1101"]]) });
    expect(partial.find((template) => template.key === "biteship_topup")!.choice!.options.map((option) => option.value)).toEqual(["cash"]);
    expect(partial.find((template) => template.key === "marketplace_withdrawal_personal")).toBeUndefined();
  });

  test("no template ever posts to an inventory account (D-14: raw materials reach inventory only through goods receipts)", () => {
    for (const template of resolved) {
      for (const lines of template.choice ? template.choice.options.map((option) => option.lines) : [template.lines!]) {
        for (const entry of lines) expect(entry.accountCode).not.toMatch(/^1-15/);
      }
    }
  });
});
