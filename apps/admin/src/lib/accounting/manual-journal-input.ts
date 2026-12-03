import { isCalendarDate, journalLinesProblems, monthEndOf, type JournalLineDraft } from "@ammari/accounting";
import { BANK_AMMARI_ACCOUNT_CODE, BANK_AMMARI_OPENED_ON, PAID_FROM_MAPPING_KEYS, PAID_FROM_SOURCES, RECEIVED_INTO_OWNER_PERSONAL_MAPPING_KEY } from "@ammari/db/schema";
import { FieldError } from "@/lib/errors";
import { PAID_FROM_CHOICE_LABELS, PAID_FROM_MESSAGES } from "@/lib/paid-from/rules";
import { parseRupiah } from "@/lib/products/money";
import { monthLabel } from "./period-rules";

// Manual journals (docs/plans/accounting.md §5, Session 4): only for what the system does not
// record (modal, prive, top-up Biteship, penarikan saldo, accruals...). Pure validation shared by the
// form's server action and the write (manual-journals.ts), so every refusal is a field message
// before anything is stored; the 0049 triggers refuse the same things again as the backstop.

export const MAX_MANUAL_JOURNAL_LINES = 40;
export const MAX_JOURNAL_DESCRIPTION_LENGTH = 500;
export const MAX_LINE_MEMO_LENGTH = 500;
/** Rp1 triliun per line: far above any real entry, and keeps every total a safe integer. */
export const MAX_LINE_AMOUNT = 1_000_000_000_000;
export const MAX_REVERSAL_REASON_LENGTH = 300;
/** "Catatan perubahan" of an edit (D-29), appended to the reversal's "Diubah menjadi JU-…". */
export const MAX_EDIT_NOTE_LENGTH = 200;

export const MANUAL_JOURNAL_MESSAGES = {
  invalidDate: "Tanggal jurnal tidak valid.",
  /** The books start (accounting_books.books_start): "Tanggal jurnal paling awal 1 Oktober 2026." */
  beforeBooks: (booksStart: string) => `Tanggal jurnal paling awal ${Number(booksStart.slice(8, 10))} ${monthLabel(booksStart)}.`,
  futureMonth: "Tanggal jurnal tidak boleh setelah akhir bulan ini.",
  closedMonth: "Bulan ini sudah ditutup. Pilih tanggal di bulan yang masih terbuka, atau minta pemilik membuka kembali bulan itu.",
  descriptionRequired: "Keterangan wajib diisi.",
  descriptionTooLong: `Keterangan maksimal ${MAX_JOURNAL_DESCRIPTION_LENGTH} karakter.`,
  tooFewLines: "Jurnal butuh paling sedikit dua baris.",
  tooManyLines: `Jurnal paling banyak ${MAX_MANUAL_JOURNAL_LINES} baris.`,
  accountRequired: "Pilih akun di setiap baris.",
  accountNotPostable: "Akun ini akun induk, nonaktif, atau tidak ada. Pilih akun lain.",
  amount: "Isi debit ATAU kredit dengan bilangan bulat lebih dari 0 (tanpa koma).",
  amountTooLarge: "Jumlah per baris terlalu besar.",
  memoTooLong: `Catatan baris maksimal ${MAX_LINE_MEMO_LENGTH} karakter.`,
  unbalanced: "Total debit dan total kredit harus sama.",
  reasonRequired: "Alasan pembalikan wajib diisi.",
  reasonTooLong: `Alasan maksimal ${MAX_REVERSAL_REASON_LENGTH} karakter.`,
  notFound: "Jurnal tidak ditemukan.",
  alreadyReversed: "Jurnal ini sudah dibalik.",
  notManual: "Hanya jurnal manual dan saldo awal yang bisa dibalik di sini. Jurnal otomatis dibalik oleh posting.",
  /** Q-12: nothing dated before 9 Oct 2026 can have moved through Bank Ammari. */
  bankNotOpened: PAID_FROM_MESSAGES.bankNotOpened,
} as const;

export interface ManualJournalLineInput {
  accountCode: string;
  /** As typed: "1.500.000", "" for none. */
  debit: string;
  credit: string;
  memo?: string | null;
}

export interface ManualJournalFormInput {
  entryDate: string;
  description: string;
  lines: ManualJournalLineInput[];
}

export interface PostableAccountInfo {
  isActive: boolean;
  isHeader: boolean;
}

export interface ValidatedManualJournal {
  entryDate: string;
  description: string;
  lines: JournalLineDraft[];
}

/** The amount of one side: 0 when blank, null when malformed. */
export function sideAmount(raw: string): number | null {
  if (raw.trim() === "") return 0;
  return parseRupiah(raw);
}

/** The latest date a manual journal may carry: the current month's last day (an accrual is dated
 * there). There is no practice month any more (books-from-october.md §4.6): every journal is official. */
export function latestManualJournalDate(today: string): string {
  return monthEndOf(today);
}

/** The form's default date: today, or the books start before the books begin. */
export function defaultManualJournalDate(today: string, booksStart: string): string {
  return today < booksStart ? booksStart : today;
}

/** Fully blank rows (no account, no amount, no memo) are a form's spare rows. */
export function isBlankLineRow(line: ManualJournalLineInput): boolean {
  return line.accountCode.trim() === "" && line.debit.trim() === "" && line.credit.trim() === "" && (line.memo ?? "").trim() === "";
}

/** Each non-blank row as a journal line: a postable account, exactly one positive side in whole
 * rupiah, an optional memo. Field keys `<prefix>.<i>.<field>`, `i` counting the rows as given (so
 * the form can point at the row on screen). Counts and balance are the caller's. */
export function validateJournalLineRows(rows: readonly ManualJournalLineInput[], accounts: ReadonlyMap<string, PostableAccountInfo>, prefix = "lines"): JournalLineDraft[] {
  const lines: JournalLineDraft[] = [];
  rows.forEach((row, index) => {
    if (isBlankLineRow(row)) return;
    const accountCode = row.accountCode.trim();
    if (accountCode === "") throw new FieldError(`${prefix}.${index}.accountCode`, MANUAL_JOURNAL_MESSAGES.accountRequired);
    const account = accounts.get(accountCode);
    if (!account || !account.isActive || account.isHeader) throw new FieldError(`${prefix}.${index}.accountCode`, MANUAL_JOURNAL_MESSAGES.accountNotPostable);
    const debit = sideAmount(row.debit);
    const credit = sideAmount(row.credit);
    if (debit === null || credit === null || (debit > 0) === (credit > 0)) throw new FieldError(`${prefix}.${index}.debit`, MANUAL_JOURNAL_MESSAGES.amount);
    if (debit > MAX_LINE_AMOUNT || credit > MAX_LINE_AMOUNT) throw new FieldError(`${prefix}.${index}.debit`, MANUAL_JOURNAL_MESSAGES.amountTooLarge);
    const memo = (row.memo ?? "").trim();
    if (memo.length > MAX_LINE_MEMO_LENGTH) throw new FieldError(`${prefix}.${index}.memo`, MANUAL_JOURNAL_MESSAGES.memoTooLong);
    lines.push({ accountCode, debit, credit, memo: memo === "" ? null : memo });
  });
  return lines;
}

/** Field keys: `entryDate`, `description`, `lines` (the whole set), `lines.<i>.<field>`. */
export function validateManualJournal(
  input: ManualJournalFormInput,
  options: { today: string; booksStart: string; accounts: ReadonlyMap<string, PostableAccountInfo>; closedMonths?: ReadonlySet<string> },
): ValidatedManualJournal {
  const entryDate = input.entryDate.trim();
  if (!isCalendarDate(entryDate)) throw new FieldError("entryDate", MANUAL_JOURNAL_MESSAGES.invalidDate);
  if (entryDate < options.booksStart) throw new FieldError("entryDate", MANUAL_JOURNAL_MESSAGES.beforeBooks(options.booksStart));
  if (entryDate > latestManualJournalDate(options.today)) throw new FieldError("entryDate", MANUAL_JOURNAL_MESSAGES.futureMonth);
  if (options.closedMonths?.has(`${entryDate.slice(0, 7)}-01`)) throw new FieldError("entryDate", MANUAL_JOURNAL_MESSAGES.closedMonth);

  const description = input.description.trim();
  if (description === "") throw new FieldError("description", MANUAL_JOURNAL_MESSAGES.descriptionRequired);
  if (description.length > MAX_JOURNAL_DESCRIPTION_LENGTH) throw new FieldError("description", MANUAL_JOURNAL_MESSAGES.descriptionTooLong);

  const lines = validateJournalLineRows(input.lines, options.accounts);
  // Bank Ammari was opened on 9 Oct 2026 (Q-12, books-from-october.md §5 step 6): a journal dated
  // earlier cannot move money through it. The templates disable the choice; this is the server half.
  if (entryDate < BANK_AMMARI_OPENED_ON) {
    const index = input.lines.findIndex((row) => !isBlankLineRow(row) && row.accountCode.trim() === BANK_AMMARI_ACCOUNT_CODE);
    if (index >= 0) throw new FieldError(`lines.${index}.accountCode`, MANUAL_JOURNAL_MESSAGES.bankNotOpened);
  }
  if (lines.length > MAX_MANUAL_JOURNAL_LINES) throw new FieldError("lines", MANUAL_JOURNAL_MESSAGES.tooManyLines);
  if (lines.length < 2) throw new FieldError("lines", MANUAL_JOURNAL_MESSAGES.tooFewLines);

  // The engine's own check (same rules as the database), so nothing this accepts is refused at commit.
  const problems = journalLinesProblems(lines);
  if (problems.some((problem) => problem.code === "unbalanced")) throw new FieldError("lines", MANUAL_JOURNAL_MESSAGES.unbalanced);
  if (problems.length > 0) throw new FieldError("lines", MANUAL_JOURNAL_MESSAGES.amount);

  return { entryDate, description, lines };
}

export function normalizeReversalReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed === "") throw new FieldError("reason", MANUAL_JOURNAL_MESSAGES.reasonRequired);
  if (trimmed.length > MAX_REVERSAL_REASON_LENGTH) throw new FieldError("reason", MANUAL_JOURNAL_MESSAGES.reasonTooLong);
  return trimmed;
}

// ---------- Templates (plan §5.5, §8 Session 4; books-from-october.md §5 step 6, S6) ----------

export interface ManualJournalTemplateLine {
  /** accounts.system_key, so a renamed or renumbered account still resolves. */
  systemKey?: string;
  /** account_mappings.mapping_key ("paid_from.*", "received_into.*"): the line follows the mapping the
   * posting rules use, so a template and a rule never disagree on where the money came from. */
  mappingKey?: string;
  side: "debit" | "credit";
}

export interface ManualJournalTemplateOption {
  value: string;
  label: string;
  /** The first day the option may be chosen (Bank Ammari from 9 Oct 2026, Q-12); null = always. */
  availableFrom: string | null;
  /** Shown while the journal's date is before availableFrom. */
  unavailableHint: string | null;
  lines: readonly ManualJournalTemplateLine[];
}

interface TemplateBase {
  key: string;
  label: string;
  description: string;
  hint: string;
}

/** Fixed lines, or a choice (one radio group) where each option brings its own lines. */
export type ManualJournalTemplate =
  | (TemplateBase & { lines: readonly ManualJournalTemplateLine[]; choice?: undefined })
  | (TemplateBase & { lines?: undefined; choice: { label: string; options: readonly ManualJournalTemplateOption[] } });

const BITESHIP_DEBIT: ManualJournalTemplateLine = { systemKey: "prepaid.biteship", side: "debit" };

/** Prefills for the recurring manual entries the plan names. The amount is always typed. No template
 * closes 3-9001 into Modal pemilik any more: the opening is zero and the pre-October items are the 1 Oct
 * contribution, credited to 3-1001 directly (Q-3). */
export const MANUAL_JOURNAL_TEMPLATES: readonly ManualJournalTemplate[] = [
  {
    key: "biteship_topup",
    label: "Top-up Saldo Biteship",
    description: "Top-up Saldo Biteship",
    hint: "Satu jurnal per top-up, dari mutasi bank atau bukti transfer (Keputusan 10). Pilih dari mana uangnya dibayar.",
    choice: {
      label: "Dibayar dari",
      options: PAID_FROM_SOURCES.map((source) => ({
        value: source,
        label: PAID_FROM_CHOICE_LABELS[source],
        availableFrom: source === "bank" ? BANK_AMMARI_OPENED_ON : null,
        unavailableHint: source === "bank" ? PAID_FROM_MESSAGES.bankNotOpenedHint : null,
        lines: [BITESHIP_DEBIT, { mappingKey: PAID_FROM_MAPPING_KEYS[source], side: "credit" as const }],
      })),
    },
  },
  {
    key: "shopee_withdrawal",
    label: "Penarikan Saldo Penjual Shopee",
    description: "Penarikan Saldo Penjual Shopee ke bank",
    hint: "Dari mutasi bank pada hari dana masuk (Keputusan 11).",
    lines: [
      { systemKey: "bank.main", side: "debit" },
      { systemKey: "seller_balance.shopee", side: "credit" },
    ],
  },
  {
    key: "tiktok_withdrawal",
    label: "Penarikan Saldo Penjual TikTok",
    description: "Penarikan Saldo Penjual TikTok ke bank",
    hint: "Dari mutasi bank pada hari dana masuk (Keputusan 11).",
    lines: [
      { systemKey: "bank.main", side: "debit" },
      { systemKey: "seller_balance.tiktok", side: "credit" },
    ],
  },
  {
    key: "marketplace_withdrawal_personal",
    label: "Penarikan saldo marketplace ke rekening pribadi",
    description: "Penarikan saldo marketplace ke rekening pribadi pemilik (prive)",
    hint: "Hanya untuk penarikan ke rekening pribadi pemilik yang tidak bisa ditandai di TikTok Keuangan. Dicatat sebagai prive (Keputusan 26).",
    choice: {
      label: "Saldo marketplace",
      options: (
        [
          ["shopee", "Saldo Penjual Shopee", "seller_balance.shopee"],
          ["tiktok", "Saldo Penjual TikTok", "seller_balance.tiktok"],
        ] as const
      ).map(([value, label, systemKey]) => ({
        value,
        label,
        availableFrom: null,
        unavailableHint: null,
        lines: [
          { mappingKey: RECEIVED_INTO_OWNER_PERSONAL_MAPPING_KEY, side: "debit" as const },
          { systemKey, side: "credit" as const },
        ],
      })),
    },
  },
  {
    key: "refund_via_midtrans",
    label: "Koreksi refund lewat Midtrans",
    description: "Koreksi: refund dikembalikan lewat dashboard Midtrans, bukan dari Bank Ammari",
    hint: "Refund yang dicatat staf dianggap dari Bank Ammari (Keputusan 9). Pakai ini bila ternyata lewat Midtrans.",
    lines: [
      { systemKey: "bank.main", side: "debit" },
      { systemKey: "receivable.midtrans", side: "credit" },
    ],
  },
];

export function findTemplate(key: string | undefined | null): ManualJournalTemplate | null {
  if (!key) return null;
  return MANUAL_JOURNAL_TEMPLATES.find((template) => template.key === key) ?? null;
}

export interface ResolvedTemplateLine {
  accountCode: string;
  side: "debit" | "credit";
}

export interface ResolvedTemplateOption {
  value: string;
  label: string;
  availableFrom: string | null;
  unavailableHint: string | null;
  lines: ResolvedTemplateLine[];
}

/** A template with today's account codes, as the form receives it. */
export interface ResolvedTemplate {
  key: string;
  label: string;
  description: string;
  hint: string;
  /** Fixed lines; null when the template has a choice. */
  lines: ResolvedTemplateLine[] | null;
  choice: { label: string; options: ResolvedTemplateOption[] } | null;
}

function resolveLines(lines: readonly ManualJournalTemplateLine[], codes: TemplateAccountCodes): ResolvedTemplateLine[] | null {
  const resolved: ResolvedTemplateLine[] = [];
  for (const line of lines) {
    const accountCode = line.mappingKey ? codes.byMappingKey.get(line.mappingKey) : line.systemKey ? codes.bySystemKey.get(line.systemKey) : undefined;
    if (!accountCode) return null;
    resolved.push({ accountCode, side: line.side });
  }
  return resolved;
}

export interface TemplateAccountCodes {
  /** accounts.system_key → code (active postable accounts only). */
  bySystemKey: ReadonlyMap<string, string>;
  /** account_mappings.mapping_key → account code. */
  byMappingKey: ReadonlyMap<string, string>;
}

/** Each template with today's codes. An option (or a fixed template) naming an account that cannot be
 * resolved is left out, never guessed; a template with no option left is dropped. Pure. */
export function resolveManualJournalTemplates(templates: readonly ManualJournalTemplate[], codes: TemplateAccountCodes): ResolvedTemplate[] {
  return templates.flatMap((template): ResolvedTemplate[] => {
    const base = { key: template.key, label: template.label, description: template.description, hint: template.hint };
    if (!template.choice) {
      const lines = resolveLines(template.lines, codes);
      return lines ? [{ ...base, lines, choice: null }] : [];
    }
    const options = template.choice.options.flatMap((option) => {
      const lines = resolveLines(option.lines, codes);
      return lines ? [{ value: option.value, label: option.label, availableFrom: option.availableFrom, unavailableHint: option.unavailableHint, lines }] : [];
    });
    return options.length > 0 ? [{ ...base, lines: null, choice: { label: template.choice.label, options } }] : [];
  });
}
