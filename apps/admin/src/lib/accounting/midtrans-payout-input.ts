// Input rules and fixed texts of Akuntansi › Payout Midtrans (docs/plans/midtrans-payout-email.md §8). Client-safe:
// the forms and the server actions share them. Nothing here ever quotes an account name or number.

export const PAYOUT_NOTE_MIN = 3;
export const PAYOUT_NOTE_MAX = 500;
export const MAX_COVERAGE_JOURNALS = 10;
export const PAYOUT_ID_PATTERN = /^P\d{6,20}$/;
/** The upload cap (§9.4), the same number the Worker, the endpoint and the raw_mime CHECK use. */
export const PAYOUT_EML_MAX_BYTES = 524_288;

export const PAYOUT_MESSAGES = {
  notFound: "Payout tidak ditemukan.",
  changed: "Data payout berubah. Muat ulang halaman lalu coba lagi.",
  note: `Catatan wajib diisi, ${PAYOUT_NOTE_MIN} sampai ${PAYOUT_NOTE_MAX} karakter.`,
  reason: `Alasan wajib diisi, ${PAYOUT_NOTE_MIN} sampai ${PAYOUT_NOTE_MAX} karakter.`,
  payoutId: "ID payout berbentuk P diikuti angka, misalnya P784240377.",
  noPayoutId: "ID payout di email ini tidak terbaca, jadi tidak bisa ditandai dicatat manual.",
  activeJournal: "Payout ini masih punya jurnal otomatis. Batalkan pembukuan dulu.",
  notApprovable: "Payout ini tidak bisa dibukukan lewat Bukukan setelah dicek.",
  nothingToApprove: "Semua pemeriksaan lolos. Payout ini dibukukan pada posting berikutnya.",
  parseFailed: "Isi email ini tidak bisa dibaca, jadi tidak bisa dibukukan. Tandai sudah dicatat manual setelah dicek.",
  negativeReceivable: "Piutang Midtrans di tanggal email ini minus. Periksa bukunya dulu.",
  remainderRequired: "Pilih akun untuk selisih yang bukan pesanan aplikasi.",
  remainderAccount: "Akun selisih harus akun pendapatan, pendapatan lain-lain atau modal yang aktif.",
  remainderChanged: "Selisihnya berubah sejak halaman dibuka. Muat ulang halaman lalu periksa lagi.",
  checksChanged: "Ada pemeriksaan baru yang gagal sejak halaman dibuka. Muat ulang halaman lalu periksa lagi.",
  notUnrejectable: "Hanya email yang ditolak lewat Tolak yang bisa dibatalkan tolakannya.",
  notRejected: "Payout ini sudah tidak ditolak. Muat ulang halaman.",
  notVoidable: "Hanya payout yang sudah dibukukan atau sudah disetujui yang bisa dibatalkan.",
  notRejectable: "Hanya payout yang belum dibukukan dan masih perlu dicek yang bisa ditolak.",
  notMarkable: "Payout ini tidak bisa ditandai dicatat manual.",
  alreadyManual: "Payout ini sudah tercatat manual dengan jurnal tersebut.",
  journalsRequired: `Isi 1 sampai ${MAX_COVERAGE_JOURNALS} nomor jurnal manual.`,
  tooManyJournals: `Satu payout paling banyak dikaitkan ke ${MAX_COVERAGE_JOURNALS} jurnal.`,
  noPayoutAccount: "Tidak satu pun jurnal ini menyentuh Piutang Midtrans atau rekening pencairan. Periksa nomornya, lalu centang konfirmasi bila memang benar.",
  bankName: "Nama bank wajib diisi, paling banyak 200 karakter.",
  accountName: "Nama pemilik rekening wajib diisi, paling banyak 200 karakter.",
  last4: "Isi hanya 4 angka terakhir rekening. Jangan isi nomor lengkap.",
  emlRequired: "Pilih file .eml.",
  emlType: "File harus berformat .eml (Download message di Gmail).",
  emlTooLarge: "File terlalu besar, maksimal 512 KB.",
  verifyRetry: "Tanda tangan email belum bisa diperiksa (DNS lambat atau bermasalah). Coba unggah lagi sebentar lagi.",
  rawGone: "Email asli sudah tidak disimpan.",
  notReparsable: "Hanya email yang perlu dicek atau sudah dicatat manual yang bisa dibaca ulang.",
  reparsePayoutIdChanged: "Nomor payout hasil baca ulang berbeda dari yang tersimpan, jadi email ini tidak diubah. Hubungi pengembang.",
  reparseWouldLoseParse: "Email ini sekarang tidak terbaca padahal sebelumnya terbaca, jadi angkanya tidak diubah. Hubungi pengembang.",
  reparseRejected: "Payout ini sudah ditolak, jadi emailnya tidak dibaca ulang. Batalkan tolakan dulu bila keliru.",
} as const;

/** The detail page's warning for an expired Midtrans signature (§4.3), the owner's own wording. */
export const DKIM_EXPIRED_NOTICE =
  "Tanda tangan Midtrans sudah kedaluwarsa (berlaku 2 jam). Tanda tangan masih cocok dengan kunci Midtrans hari ini, tapi waktu kirimnya tidak bisa dibuktikan. Cocokkan dengan mutasi bank sebelum membukukan.";

export const PAYOUT_TABS = ["booked", "review", "rejected", "manual"] as const;
export type PayoutTab = (typeof PAYOUT_TABS)[number];

export const PAYOUT_TAB_LABELS: Record<PayoutTab, string> = {
  booked: "Dibukukan",
  review: "Perlu dicek",
  rejected: "Ditolak",
  manual: "Sudah dicatat manual",
};

export function parsePayoutTab(raw: string | string[] | undefined): PayoutTab {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return PAYOUT_TABS.find((tab) => tab === value) ?? "review";
}

/** Journal numbers as typed: separated by commas, spaces or new lines; upper-cased; duplicates dropped. */
export function parseEntryNos(raw: string): string[] {
  return [...new Set(raw.split(/[\s,;]+/).map((part) => part.trim().toUpperCase()).filter(Boolean))];
}

/** An amount in sen as rupiah, with the decimals only when they are not ,00. */
export function formatSen(sen: number): string {
  const sign = sen < 0 ? "-" : "";
  const abs = Math.abs(sen);
  const rupiah = Math.floor(abs / 100).toLocaleString("id-ID");
  const rest = abs % 100;
  return `${sign}Rp ${rupiah}${rest === 0 ? "" : `,${String(rest).padStart(2, "0")}`}`;
}

const REJECT_REASON_LABELS: Record<string, string> = {
  dkim_missing: "Tidak ada tanda tangan Midtrans (bisa karena diteruskan dengan tombol Forward biasa).",
  dkim_fail: "Tanda tangan Midtrans tidak cocok dengan isi email.",
  dkim_wrong_domain: "Ditandatangani oleh pengirim yang bukan Midtrans.",
  dkim_headers_unsigned: "Tanda tangan tidak mencakup pengirim, judul dan tanggal email.",
  dkim_body_length_limited: "Tanda tangan hanya mencakup sebagian isi email.",
  dkim_weak_algorithm: "Tanda tangan memakai algoritma lemah.",
  from_mismatch: "Alamat pengirim bukan noreply@midtrans.com.",
  subject_mismatch: "Judul email bukan Payout Request.",
  date_invalid: "Tanggal email tidak terbaca.",
  date_out_of_range: "Tanggal email di luar rentang pembukuan.",
  mime_invalid: "Format email tidak bisa dibaca.",
  payout_duplicate: "Email lain untuk payout yang sama sudah ada (angkanya sama).",
  payout_conflict: "Email lain untuk payout yang sama sudah ada, tetapi angkanya berbeda.",
  owner_rejected: "Ditolak oleh staf (Tolak).",
};

export function rejectReasonLabel(code: string | null): string {
  if (code === null) return "Ditolak.";
  return REJECT_REASON_LABELS[code] ?? `Ditolak (${code}).`;
}

const FIELD_LABELS: Record<string, string> = {
  payout_id: "ID payout",
  gross: "Gross payout amount",
  mdr: "MDR",
  transaction_fee: "Transaction fee",
  refund: "Refund",
  transfer_fee: "Transfer fee",
  net: "Net (Rounded) Payout Amount",
  account_number: "nomor rekening tujuan",
  account_name: "nama rekening tujuan",
  bank_name: "bank tujuan",
  branch: "cabang",
};

const PROBLEM_LABELS: Record<string, string> = {
  missing: "tidak ditemukan",
  duplicate: "muncul lebih dari sekali",
  bad_amount: "jumlahnya tidak terbaca",
};

/** A parse problem code (`missing:transfer_fee`) in Indonesian; an unknown code is shown as it is. */
export function parseProblemLabel(code: string): string {
  const [kind = "", field = ""] = code.split(":");
  const label = PROBLEM_LABELS[kind];
  return label && field ? `${FIELD_LABELS[field] ?? field}: ${label}` : `Masalah format: ${code}`;
}
