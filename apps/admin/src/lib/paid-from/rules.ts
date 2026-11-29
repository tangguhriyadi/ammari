import { BANK_AMMARI_OPENED_ON, PAID_FROM_BACKFILL_BEFORE, PAID_FROM_SOURCES, type BusinessExpenseMethod, type PaidFromSource } from "@ammari/db/schema";

// "Dibayar dari" (docs/plans/books-from-october.md §7.1, Q-10, Q-12): where the money of an
// expense, ad, PO payment, production payment or legacy purchase came from. Client-safe (no server
// imports): the forms give the same answer the server does. Migration 0067's triggers are the
// database half (the Bank Ammari floor, the closed month).

export const PAID_FROM_LABELS: Record<PaidFromSource, string> = {
  bank: "Bank Ammari",
  cash: "Kas",
  owner_personal: "Dana pribadi pemilik",
};

/** The radio labels: the third says what it means in the books (Q-1). */
export const PAID_FROM_CHOICE_LABELS: Record<PaidFromSource, string> = {
  ...PAID_FROM_LABELS,
  owner_personal: "Dana pribadi pemilik (setoran modal)",
};

export const PAID_FROM_MESSAGES = {
  required: "Pilih sumber dana di Dibayar dari.",
  bankNotOpened: "Rekening Bank Ammari baru dibuka 9 Oktober 2026. Pilih Dana pribadi pemilik.",
  bankNotOpenedHint: "Rekening Bank Ammari baru dibuka 9 Oktober 2026.",
  octNovHint: "Pembelian dan biaya Oktober dan November biasanya dibayar dari dana pribadi pemilik.",
  unusual: "Metode dan sumber dana jarang dipakai bersama. Periksa lagi.",
  notApplicable: "Biaya dari saldo marketplace tidak memakai Dibayar dari.",
  monthClosed: "Bulan sudah ditutup, jadi sumber dana tidak bisa diubah. Buka kembali bulannya dulu di Tutup buku.",
  voided: "Catatan ini sudah dibatalkan, jadi sumber dananya tidak bisa diubah.",
  notFound: "Catatan tidak ditemukan.",
} as const;

export function isPaidFromSource(value: unknown): value is PaidFromSource {
  return typeof value === "string" && (PAID_FROM_SOURCES as readonly string[]).includes(value);
}

/** A marketplace balance never left Bank, Kas or the owner, so it has no source (Q-10). */
export function paidFromApplies(method: BusinessExpenseMethod): boolean {
  return method !== "platform_balance";
}

/** `date` is the record's Jakarta date (YYYY-MM-DD). Empty = not typed yet: the date field has its
 * own error, so the choice is not disabled. */
export function bankAmmariAllowedOn(date: string): boolean {
  return date === "" || date >= BANK_AMMARI_OPENED_ON;
}

/** Why this choice cannot be saved, or null. An unusual pair is NOT a problem (it only warns). */
export function paidFromProblem(paidFrom: PaidFromSource | null, date: string, method: BusinessExpenseMethod): string | null {
  if (!paidFromApplies(method)) return paidFrom === null ? null : PAID_FROM_MESSAGES.notApplicable;
  if (paidFrom === null) return PAID_FROM_MESSAGES.required;
  if (paidFrom === "bank" && !bankAmmariAllowedOn(date)) return PAID_FROM_MESSAGES.bankNotOpened;
  return null;
}

/** Q-10: Kas with Transfer or Kartu, Bank Ammari with Tunai. A warning, never a block. */
export function isUnusualPaidFrom(method: BusinessExpenseMethod, paidFrom: PaidFromSource | null): boolean {
  if (paidFrom === "cash") return method === "transfer" || method === "card";
  return paidFrom === "bank" && method === "cash";
}

/** The records 0067 backfilled are the ones before 1 Dec 2026. */
export function showsOctNovHint(date: string): boolean {
  return date !== "" && date < PAID_FROM_BACKFILL_BEFORE;
}

/** unreviewed = set by 0067's backfill, nobody checked it yet. */
export type PaidFromReviewState = "not_applicable" | "unset" | "unreviewed" | "chosen";

export function paidFromReviewState(record: { paidFrom: PaidFromSource | null; method: BusinessExpenseMethod; setByStaff: boolean }): PaidFromReviewState {
  if (!paidFromApplies(record.method)) return "not_applicable";
  if (record.paidFrom === null) return "unset";
  return record.setByStaff ? "chosen" : "unreviewed";
}

export const PAID_FROM_UNSET_LABEL = "Belum dipilih";
export const PAID_FROM_UNREVIEWED_LABEL = "Default, belum diperiksa";

export const PAID_FROM_FILTERS = [...PAID_FROM_SOURCES, "unreviewed", "unset"] as const;
export type PaidFromFilter = (typeof PAID_FROM_FILTERS)[number];

export const PAID_FROM_FILTER_LABELS: Record<PaidFromFilter, string> = {
  ...PAID_FROM_LABELS,
  unreviewed: PAID_FROM_UNREVIEWED_LABEL,
  unset: PAID_FROM_UNSET_LABEL,
};

export function parsePaidFromFilter(value: string | undefined): PaidFromFilter | undefined {
  return PAID_FROM_FILTERS.find((key) => key === value);
}
