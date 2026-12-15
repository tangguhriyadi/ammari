import type { AccountNormalBalance, AccountType, CashFlowGroup, JournalEntryKind, PaidFromSource, TaxpayerType } from "@ammari/db/schema";
import { formatBalance, formatDay } from "./format";
import { PAID_FROM_LABELS } from "@/lib/paid-from/rules";

// Indonesian labels for the ledger pages (docs/plans/accounting.md §6). Keys are the posting
// sources and issue codes the engine writes (packages/accounting); an unknown value falls back to
// a neutral label instead of failing, since later sessions add sources before this file knows them.

export const JOURNAL_SOURCE_TYPE_LABELS = {
  business_expense: "Biaya",
  supplier_payment: "Pembayaran supplier",
  goods_receipt_item: "Penerimaan barang",
  purchase: "Pembelian",
  defect_movement: "Barang cacat",
  fabric_stock_movement: "Stok kain",
  accessory_movement: "Stok aksesoris",
  production_batch: "Batch produksi",
  stock_movement: "Stok barang jadi",
  order: "Pesanan",
  payment: "Pembayaran Midtrans",
  shipment: "Pengiriman kurir",
  order_channel_fee: "Biaya Midtrans",
  order_settlement: "Pencairan Midtrans",
  midtrans_payout: "Payout Midtrans",
} as const;
export type JournalSourceType = keyof typeof JOURNAL_SOURCE_TYPE_LABELS;

export function sourceTypeLabel(sourceType: string | null): string {
  if (sourceType === null) return "Jurnal manual";
  return (JOURNAL_SOURCE_TYPE_LABELS as Record<string, string>)[sourceType] ?? "Sumber lain";
}

const SOURCE_EVENT_LABELS: Record<string, string> = {
  paid: "Dicatat",
  void: "Dibatalkan",
  received: "Diterima",
  reversed: "Penerimaan dibatalkan",
  closed_overpaid: "Ditutup, lebih bayar",
  return_out: "Diretur ke supplier",
  adjustment: "Penyesuaian",
  legacy_purchase: "Pembelian lama",
  legacy_purchase_void: "Pembelian lama dibatalkan",
  legacy_stock: "Barang jadi cara lama",
  sale: "Barang keluar",
  return: "Barang kembali",
  recognised: "Penjualan diakui",
  collected: "Uang masuk",
  returned: "Retur",
  cancelled_paid: "Dibatalkan setelah dibayar",
  channel_fees: "Biaya marketplace",
  refunded: "Dana dikembalikan",
  gateway_refunded: "Dana dikembalikan lewat Midtrans",
  chargeback: "Chargeback",
  charged: "Ongkir kurir",
  cancelled: "Pengiriman dibatalkan",
  mdr: "Biaya Midtrans",
  settled: "Pencairan",
};

export function sourceEventLabel(sourceEvent: string | null): string | null {
  if (sourceEvent === null) return null;
  return SOURCE_EVENT_LABELS[sourceEvent] ?? null;
}

export const JOURNAL_KIND_LABELS: Record<JournalEntryKind, string> = {
  system: "Otomatis",
  manual: "Manual",
  opening: "Saldo awal",
  reversal: "Pembalik",
  closing: "Penutup",
  depreciation: "Penyusutan",
};

const METHOD_LABELS: Record<string, string> = {
  cash: "Tunai",
  transfer: "Transfer",
  card: "Kartu",
  platform_balance: "Saldo marketplace",
};

/** paid_from_missing (books-from-october.md §4.2): which record still needs its "Dibayar dari". */
function paidFromMissingMessage(details: Record<string, unknown>): string {
  const text = (key: string) => (typeof details[key] === "string" ? (details[key] as string) : "");
  const day = (key: string) => (text(key) ? ` tanggal ${formatDay(text(key))}` : "");
  const tail = "Pilih sumber dananya (Bank Ammari, Kas atau Dana pribadi pemilik) agar bisa dibukukan.";
  switch (text("recordType")) {
    case "business_expense":
      return `Biaya ${text("expenseNo")}${day("expenseDate")} belum diisi Dibayar dari. ${tail}`;
    case "supplier_payment":
      return `Pembayaran ${text("paymentNo")}${day("paidAt")} (${text("documentNo")}) belum diisi Dibayar dari, jadi pembayaran ini dan kejadian sesudahnya di dokumen yang sama belum bisa dibukukan. ${tail}`;
    case "legacy_purchase":
      return `Pembelian lama "${text("itemName")}"${day("purchasedAt")} belum diisi Dibayar dari. ${tail}`;
    default:
      return `Catatan ini belum diisi Dibayar dari. ${tail}`;
  }
}

/** What a posting issue means and what to do about it. */
export function postingIssueMessage(issueCode: string, details: Record<string, unknown>): string {
  const text = (key: string) => (typeof details[key] === "string" ? (details[key] as string) : "");
  switch (issueCode) {
    case "unmapped_expense_category":
      return `Kategori biaya "${text("categoryName") || text("category")}" belum dipetakan ke akun. Petakan dulu agar biaya ini bisa dibukukan.`;
    case "unmapped_payment_method":
      return `Cara bayar "${METHOD_LABELS[text("method")] ?? text("method")}" belum dipetakan ke akun kas atau bank.`;
    case "unmapped_supplier_payable":
      return "Akun utang supplier belum dipetakan.";
    case "expense_mapped_to_inventory":
      return `Kategori biaya dipetakan ke akun persediaan ${text("accountCode")}. Bahan masuk persediaan hanya lewat penerimaan barang; petakan kategori ini ke akun beban.`;
    case "purchase_guard_violation":
      return "Pembelian dan pembayaran supplier tidak boleh dibukukan ke akun beban. Periksa pemetaan akun utang supplier.";
    case "receipt_value_missing":
      return `Nilai penerimaan ${text("receiptNo")} tidak ditemukan di catatan stok, jadi penerimaan ini dan kejadian sesudahnya di dokumen yang sama belum bisa dibukukan.`;
    case "receipt_value_invalid":
      return `Nilai penerimaan ${text("receiptNo")} di catatan stok tidak wajar (negatif), jadi dokumen ini belum bisa dibukukan.`;
    case "receipt_reversal_unmatched":
      return `Pembatalan penerimaan ${text("receiptNo")} tidak menemukan penerimaan aslinya, jadi dokumen ini belum bisa dibukukan.`;
    case "purchase_chain_inconsistent":
      return "Urutan kejadian dokumen pembelian ini tidak konsisten, jadi belum bisa dibukukan. Hubungi pengelola aplikasi.";
    case "paid_from_missing":
      return paidFromMissingMessage(details);
    case "unmapped_paid_from":
      return `Sumber dana "${PAID_FROM_LABELS[text("paidFrom") as PaidFromSource] ?? text("paidFrom")}" belum dipetakan ke akun (kunci ${text("mappingKey")}).`;
    case "unmapped_received_into":
      return `Akun prive untuk uang yang masuk ke rekening pribadi pemilik belum dipetakan (kunci ${text("mappingKey")}).`;
    case "legacy_purchase_value_invalid":
      return `Nilai pembelian lama "${text("itemName")}" tidak wajar (negatif), jadi tidak dibukukan. Hubungi pengelola aplikasi.`;
    case "legacy_raw_purchase":
      return `Pembelian bahan "${text("itemName")}" dicatat dengan cara lama (tanpa dokumen pembelian). Bahan masuk buku hanya lewat penerimaan barang; buat jurnal manual bila perlu.`;
    case "adjustment_reason_missing":
      return "Penyesuaian stok tanpa alasan tidak bisa dipilihkan akun bebannya.";
    case "manual_payment_missing":
      return `Pesanan manual ${text("orderNo")} belum dicatat cara bayar dan rekening tujuannya. Isi lewat tombol Isi cara bayar di halaman pesanan.`;
    case "marketplace_ship_date_missing":
      return `Pesanan ${text("orderNo")} belum punya tanggal kirim asli dari file ekspor marketplace, jadi penjualannya belum dibukukan (tanggal unggah tidak dipakai). Biaya marketplace dan retur pesanan ini menunggu sampai tanggalnya ada.`;
    case "payment_chargeback":
      return `Pembayaran ${text("providerOrderId")} pesanan ${text("orderNo")} terkena chargeback. Jumlahnya tidak tercatat, jadi buat jurnal manual sesuai laporan Midtrans.`;
    case "unmapped_sales_channel":
      return `Kanal penjualan "${text("channelId")}" belum dipetakan ke akun penjualan.`;
    case "unmapped_defect_sales":
      return `Penjualan barang cacat pesanan ${text("orderNo")} belum bisa dibukukan: kunci revenue.defect_goods belum dipetakan ke akun penjualan. Petakan di Pemetaan akun.`;
    case "unmapped_fixed_asset_disposal":
      return "Akun laba/rugi pelepasan aset tetap belum dipetakan (kunci fixed_asset.disposal_result), jadi pelepasan aset ini belum dibukukan.";
    case "account_not_postable":
      return "Akun tujuan sudah nonaktif, berupa akun induk, atau tidak ada.";
    case "missing_system_account":
      return "Akun sistem tidak ditemukan di daftar akun.";
    case "invalid_journal":
      return "Jurnal tidak seimbang atau tidak valid, sehingga tidak dibukukan.";
    // W12 Midtrans payouts (docs/plans/midtrans-payout-email.md §6.1). Never quotes an account name or digits.
    case "midtrans_payout_not_eligible":
      return `Payout Midtrans ${text("payoutId")} belum boleh dibukukan otomatis (${
        text("reason") === "dkim_expired_unreviewed" ? "tanda tangan email kedaluwarsa, perlu dicek pemilik" : text("reason") === "owner_rejected" ? "payout ini ditolak; pakai Batalkan tolakan bila keliru" : "status email tidak bisa dibukukan"
      }).`;
    case "midtrans_payout_amounts_mismatch":
      return `Angka di email payout Midtrans ${text("payoutId")} tidak saling cocok (bruto, potongan dan bersih). Email tidak dibukukan; tandai sudah dicatat manual setelah dicek.`;
    case "midtrans_payout_fractional_amount":
      return `Email payout Midtrans ${text("payoutId")} memuat jumlah dengan sen, jadi tidak dibukukan otomatis. Tandai sudah dicatat manual setelah dicek.`;
    case "midtrans_payout_destination_mismatch":
      return `Rekening tujuan di email payout Midtrans ${text("payoutId")} tidak sama dengan Pengaturan rekening tujuan. Periksa pengaturannya, atau Bukukan setelah dicek bila uangnya memang masuk ke Bank Ammari.`;
    case "midtrans_payout_settings_missing":
      return `Pengaturan rekening tujuan payout Midtrans belum diisi, jadi payout ${text("payoutId")} belum dibukukan.`;
    case "midtrans_payout_covered":
      return `Payout Midtrans ${text("payoutId")} sudah dicatat manual, jadi tidak dibukukan lagi.`;
    case "midtrans_payout_duplicate":
      return `Payout Midtrans ${text("payoutId")} punya lebih dari satu email aktif, jadi tidak dibukukan.`;
    case "midtrans_payout_conflict":
      return `Ada email lain untuk payout Midtrans ${text("payoutId")} dengan angka berbeda. Periksa keduanya sebelum Bukukan setelah dicek.`;
    case "midtrans_payout_gross_exceeds_open": {
      const amount = (key: string) => (typeof details[key] === "number" ? formatBalance(details[key] as number) : "-");
      return `Bruto payout Midtrans ${text("payoutId")} (${amount("gross")}) lebih besar dari Piutang Midtrans yang terbuka (${amount("open")}). Selisih ${amount("remainder")} bukan pesanan aplikasi (misalnya transaksi uji); pilih akunnya lewat Bukukan setelah dicek. Tidak pernah ditebak.`;
    }
    case "midtrans_payout_refund_present":
      return `Payout Midtrans ${text("payoutId")} memuat refund. Periksa jurnal refund-nya (D-9) lalu Bukukan setelah dicek.`;
    case "midtrans_payout_orders_unposted": {
      const amount = typeof details.amount === "number" ? formatBalance(details.amount) : "-";
      return `Payout Midtrans ${text("payoutId")} lebih besar dari Piutang Midtrans yang terbuka, tetapi ${typeof details.count === "number" ? details.count : "beberapa"} pembayaran web (${amount}) sampai tanggal email belum dibukukan (jurnal penjualan). Selisihnya belum bisa dipilih karena pesanan itu bisa terhitung dua kali. Payout ditahan sampai jurnal penjualannya dibukukan; periksa Perlu dicek di Jurnal umum lalu Posting sekarang.`;
    }
    case "midtrans_payout_remainder_stale": {
      const amount = (key: string) => (typeof details[key] === "number" ? formatBalance(details[key] as number) : "-");
      return `Selisih yang disetujui untuk payout Midtrans ${text("payoutId")} (${amount("chosenRemainder")}) tidak sama lagi dengan bruto dikurangi Piutang Midtrans yang terbuka (${amount("remainder")}), karena pembukuan lain berubah. Bukukan setelah dicek lagi dengan angka baru.`;
    }
    case "midtrans_payout_remainder_invalid":
      return `Sisa (remainder) yang dipilih untuk payout Midtrans ${text("payoutId")} tidak valid. Periksa lagi lewat Bukukan setelah dicek.`;
    case "posting_failed":
      return `Gagal dibukukan: ${text("message") || "kesalahan tidak dikenal"}. Coba posting lagi.`;
    default:
      return "Sumber ini belum bisa dibukukan.";
  }
}

// ---------- Data Master Akun, Pemetaan akun, Pengaturan pajak (Session 3) ----------

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  asset: "Aset",
  liability: "Kewajiban",
  equity: "Ekuitas",
  revenue: "Pendapatan",
  contra_revenue: "Pengurang pendapatan",
  cogs: "HPP",
  expense: "Beban",
  other_income: "Pendapatan lain-lain",
  other_expense: "Beban lain-lain",
  tax: "Pajak",
};

export const NORMAL_BALANCE_LABELS: Record<AccountNormalBalance, string> = {
  debit: "Debit",
  credit: "Kredit",
};

export const CASH_FLOW_GROUP_LABELS: Record<CashFlowGroup, string> = {
  operating: "Operasi",
  investing: "Investasi",
  financing: "Pendanaan",
  cash: "Kas, bank & saldo",
  none: "Tidak dihitung",
};

export const TAXPAYER_TYPE_LABELS: Record<TaxpayerType, string> = {
  individual: "Orang pribadi",
  company: "Badan (PT)",
};

export const PAYMENT_METHOD_MAPPING_LABELS: Record<string, string> = {
  "cash.method.cash": "Tunai",
  "cash.method.transfer": "Transfer",
  "cash.method.card": "Kartu (debit)",
  "cash.midtrans_payout": "Pencairan Midtrans",
  "cash.tiktok_payout": "Pencairan Saldo Penjual TikTok",
};

/** "Dibayar dari" and Prive (docs/plans/books-from-october.md §3.2, migration 0067). */
export const FUNDING_MAPPING_LABELS: Record<string, string> = {
  "paid_from.bank": "Dibayar dari: Bank Ammari",
  "paid_from.cash": "Dibayar dari: Kas",
  "paid_from.owner_personal": "Dibayar dari: Dana pribadi pemilik (setoran modal)",
  "received_into.owner_personal": "Uang masuk ke rekening pribadi pemilik (prive)",
};
