import "server-only";
import { sql } from "drizzle-orm";
import { checkPostingCompleteness, defaultPostingSources, getBooksStart, type Database as LedgerDatabase } from "@ammari/accounting/runner";
import { monthEndOf } from "@ammari/accounting";
import { defaultDb, type Database } from "@/lib/db";
import { formatRupiah } from "@ammari/ui/lib";
import { getActiveOpening, isContributionPending } from "./opening-balance";
import { monthLabel, REVIEWED_MONTHS } from "./period-rules";

// Tutup buku: the October/November 2026 review panel (docs/plans/books-from-october.md §7.3, §15,
// session S6). For each of the two months that had already passed when the books moved to 1 October
// (A4) and is still open: what the owner still has to back-enter or check before closing it, each with
// a link to where it is fixed (the §15 "Data yang perlu diinput pemilik" checklist). Every item is a
// WARNING only (Q-11): blocking stays as the close already does it (open posting issues need a written
// reason, check 5 gaps block, and October waits for the 1 Oct contribution, periodCloseRefusal). The one
// "blocker" item here only mirrors that last refusal. October closes once the owner says the
// back-entry is complete (Q-13). Read with accounting.view (the Tutup buku page).

export type ReviewLevel = "blocker" | "warning" | "info" | "ok";

export interface ReviewLink {
  label: string;
  href: string;
}

export interface ReviewItem {
  key: string;
  title: string;
  detail: string;
  count: number;
  level: ReviewLevel;
  links: ReviewLink[];
}

export interface MonthReview {
  month: string;
  label: string;
  items: ReviewItem[];
}

type Row = Record<string, unknown>;

async function one<T extends Row>(db: Database, query: ReturnType<typeof sql>): Promise<T> {
  const [row] = (await db.execute(query)) as unknown as T[];
  if (!row) throw new Error("review query returned no row");
  return row;
}

const num = (value: unknown): number => Number(value ?? 0);
const level = (count: number): ReviewLevel => (count > 0 ? "warning" : "ok");

/** The first day expenses were recorded in the app (migration 0042) and supplier payments (0038). */
const EXPENSES_RECORDED_FROM = "2026-10-27";
const PAYMENTS_RECORDED_FROM = "2026-10-24";

/** The Jakarta instant range [from 00:00, the day after `to` 00:00) as SQL timestamptz bounds. */
function jakartaBounds(from: string, to: string) {
  return {
    start: sql`(${from}::date::timestamp at time zone 'Asia/Jakarta')`,
    end: sql`((${to}::date + 1)::timestamp at time zone 'Asia/Jakarta')`,
  };
}

async function reviewMonth(db: Database, month: string, booksStart: string, now: Date): Promise<MonthReview> {
  const from = month;
  const to = monthEndOf(month);
  const { start, end } = jakartaBounds(from, to);
  const isOctober = month === booksStart;
  const range = `from=${from}&to=${to}`;
  const issuesHref = `/accounting/journal?issueMonth=${month}#posting-issues-heading`;

  const [counts, completeness] = await Promise.all([
    one<{
      issues: number;
      manual_payment_missing: number;
      expenses: number;
      unpaid_purchases: number;
      unpaid_batches: number;
      legacy_active: number;
      unreviewed_expenses: number;
      unreviewed_payments: number;
      unreviewed_legacy: number;
      payouts: number;
      payout_amount: string;
      payouts_personal: number;
    }>(
      db,
      sql`select
        -- Undated issues count in every month's close (countOpenIssues), so here too.
        (select count(*) from posting_issues where resolved_at is null and (source_date between ${from}::date and ${to}::date or source_date is null))::int as issues,
        (select count(*) from posting_issues where resolved_at is null and issue_code = 'manual_payment_missing' and source_date between ${from}::date and ${to}::date)::int as manual_payment_missing,
        (select count(*) from business_expenses where voided_at is null and expense_date between ${from}::date and ${to}::date)::int as expenses,
        (select count(*) from purchases p where p.status <> 'cancelled' and p.ordered_at between ${from}::date and ${to}::date
          and not exists (select 1 from supplier_payments sp where sp.purchase_id = p.id and sp.voided_at is null))::int as unpaid_purchases,
        (select count(*) from production_batches pb where pb.status = 'posted' and pb.posted_at >= ${start} and pb.posted_at < ${end}
          and exists (select 1 from production_batch_costs c where c.production_batch_id = pb.id and c.total > 0)
          and not exists (select 1 from supplier_payments sp where sp.production_batch_id = pb.id and sp.voided_at is null))::int as unpaid_batches,
        -- Active legacy purchases without an active attachment (books-from-october.md §6.3, Q-11: a warning only).
        ((select count(*) from fabric_stock_movements m where m.type = 'purchase' and m.ref_type <> 'goods_receipt' and m.purchased_at between ${from}::date and ${to}::date
            and not exists (select 1 from fabric_stock_movements v where v.voids_movement_id = m.id)
            and not exists (select 1 from record_attachments ra where ra.fabric_stock_movement_id = m.id and ra.voided_at is null))
          + (select count(*) from accessory_movements m where m.type = 'purchase' and m.ref_type <> 'goods_receipt' and m.purchased_at between ${from}::date and ${to}::date
            and not exists (select 1 from accessory_movements v where v.voids_movement_id = m.id)
            and not exists (select 1 from record_attachments ra where ra.accessory_movement_id = m.id and ra.voided_at is null)))::int as legacy_active,
        (select count(*) from business_expenses where voided_at is null and paid_from is not null and paid_from_set_by_staff_user_id is null
          and expense_date between ${from}::date and ${to}::date)::int as unreviewed_expenses,
        (select count(*) from supplier_payments where voided_at is null and paid_from is not null and paid_from_set_by_staff_user_id is null
          and paid_at between ${from}::date and ${to}::date)::int as unreviewed_payments,
        (select count(*) from legacy_purchase_funding f
          left join fabric_stock_movements fm on fm.id = f.fabric_stock_movement_id
          left join accessory_movements am on am.id = f.accessory_movement_id
          where f.set_by_staff_user_id is null and coalesce(fm.purchased_at, am.purchased_at) between ${from}::date and ${to}::date
            and not exists (select 1 from fabric_stock_movements v where v.voids_movement_id = f.fabric_stock_movement_id)
            and not exists (select 1 from accessory_movements v where v.voids_movement_id = f.accessory_movement_id))::int as unreviewed_legacy,
        (select count(*) from tiktok_payouts tp where tp.held_reason is null and tp.amount >= 0 and coalesce(tp.paid_time, tp.create_time) >= ${start} and coalesce(tp.paid_time, tp.create_time) < ${end})::int as payouts,
        (select coalesce(sum(tp.amount), 0) from tiktok_payouts tp where tp.held_reason is null and tp.amount >= 0 and coalesce(tp.paid_time, tp.create_time) >= ${start} and coalesce(tp.paid_time, tp.create_time) < ${end})::bigint as payout_amount,
        (select count(*) from tiktok_payouts tp where tp.held_reason is null and tp.amount >= 0 and coalesce(tp.paid_time, tp.create_time) >= ${start} and coalesce(tp.paid_time, tp.create_time) < ${end}
          and exists (select 1 from tiktok_payout_destinations d where d.payment_id = tp.payment_id and d.removed_at is null))::int as payouts_personal`,
    ),
    checkPostingCompleteness(db as unknown as LedgerDatabase, { from, to }, { sources: defaultPostingSources(now) }),
  ]);

  const items: ReviewItem[] = [];
  const issues = num(counts.issues);
  items.push({
    key: "issues",
    title: "Sumber yang belum bisa dibukukan",
    detail: issues > 0 ? `${issues} sumber di bulan ini (atau tanpa tanggal) masih di Perlu dicek.` : "Tidak ada sumber yang tertahan di bulan ini.",
    count: issues,
    level: level(issues),
    links: [{ label: "Buka Perlu dicek", href: issuesHref }],
  });
  const gaps = completeness.gaps.length;
  items.push({
    key: "gaps",
    title: "Belum dibukukan ulang sejak berubah",
    detail: gaps > 0 ? `${gaps} sumber berubah setelah posting terakhir. Jalankan Posting sekarang.` : "Semua sumber di bulan ini sudah dibukukan.",
    count: gaps,
    level: level(gaps),
    links: [{ label: "Rekonsiliasi", href: `/accounting/reconciliation?date=${to}` }],
  });

  if (isOctober) {
    const pending = await isContributionPending(db);
    const active = pending ? null : await getActiveOpening(db);
    items.push({
      key: "contribution",
      title: "Barang sebelum 1 Oktober (setoran modal barang)",
      detail: pending
        ? "Barang sebelum 1 Oktober belum dibukukan. Oktober tidak bisa ditutup sebelum Setoran modal barang 1 Oktober 2026 dibukukan."
        : active
          ? `Sudah dibukukan: ${active.entryNo}.`
          : "Tidak ada barang atau saldo sebelum 1 Oktober yang tercatat.",
      count: pending ? 1 : 0,
      level: pending ? "blocker" : "ok",
      links: [{ label: "Buka Saldo awal", href: "/accounting/opening-balance" }],
    });
  }

  const expenses = num(counts.expenses);
  items.push({
    key: "back_entry_expenses",
    title: "Biaya dan iklan yang belum tercatat",
    detail: isOctober
      ? `${expenses} biaya dan iklan tercatat di Oktober. Biaya sebelum 27 Oktober 2026 belum dicatat aplikasi saat itu: masukkan yang belum, dengan Dibayar dari dan buktinya.`
      : `${expenses} biaya dan iklan tercatat di ${monthLabel(month)}. Periksa tidak ada yang terlewat.`,
    count: expenses,
    level: isOctober ? "warning" : "info",
    links: [
      { label: "Biaya", href: `/expenses?${isOctober ? `from=${from}&to=${dayBefore(EXPENSES_RECORDED_FROM)}` : range}` },
      { label: "Iklan", href: `/ads?${isOctober ? `from=${from}&to=${dayBefore(EXPENSES_RECORDED_FROM)}` : range}` },
    ],
  });

  const unpaidPurchases = num(counts.unpaid_purchases);
  const unpaidBatches = num(counts.unpaid_batches);
  const unpaid = unpaidPurchases + unpaidBatches;
  items.push({
    key: "unpaid_documents",
    title: "Pembayaran pemasok dan penjahit",
    detail: `${unpaidPurchases} pesanan pembelian dan ${unpaidBatches} batch produksi di bulan ini belum punya catatan pembayaran.${isOctober ? ` Pembayaran sebelum ${dayLabel(PAYMENTS_RECORDED_FROM)} belum dicatat aplikasi saat itu.` : ""}`,
    count: unpaid,
    level: level(unpaid),
    links: [
      { label: "Pembelian", href: "/purchases" },
      { label: "Produksi", href: "/production" },
    ],
  });

  const manualPayments = num(counts.manual_payment_missing);
  items.push({
    key: "manual_payments",
    title: "Pesanan manual tanpa catatan pembayaran",
    detail:
      manualPayments > 0
        ? `${manualPayments} pesanan manual belum diisi cara bayarnya. Isi cara bayar di pesanan; pilih Rekening pribadi pemilik (prive) bila uangnya masuk ke rekening pribadi.`
        : "Semua pesanan manual di bulan ini sudah punya catatan pembayaran.",
    count: manualPayments,
    level: level(manualPayments),
    links: [
      { label: "Buka Perlu dicek", href: issuesHref },
      { label: "Pesanan", href: "/orders" },
    ],
  });

  const legacy = num(counts.legacy_active);
  items.push({
    key: "legacy_without_proof",
    title: "Pembelian lama tanpa lampiran",
    detail: legacy > 0 ? `${legacy} pembelian lama di bulan ini belum punya lampiran bukti. Hanya peringatan, tidak menahan tutup buku.` : "Tidak ada pembelian lama di bulan ini.",
    count: legacy,
    level: level(legacy),
    links: [{ label: "Pembelian lama", href: "/purchases/legacy" }],
  });

  const unreviewedExpenses = num(counts.unreviewed_expenses);
  const unreviewedPayments = num(counts.unreviewed_payments);
  const unreviewedLegacy = num(counts.unreviewed_legacy);
  const unreviewed = unreviewedExpenses + unreviewedPayments + unreviewedLegacy;
  items.push({
    key: "paid_from_unreviewed",
    title: "Dibayar dari: default belum diperiksa",
    detail:
      unreviewed > 0
        ? `${unreviewedExpenses} biaya dan iklan, ${unreviewedPayments} pembayaran pemasok atau penjahit, dan ${unreviewedLegacy} pembelian lama masih memakai default Dana pribadi pemilik. Ubah yang ternyata dibayar dari Bank Ammari atau Kas.`
        : "Semua sumber dana di bulan ini sudah diperiksa.",
    count: unreviewed,
    level: level(unreviewed),
    links: [
      { label: "Biaya", href: `/expenses?${range}&paidFrom=unreviewed` },
      { label: "Iklan", href: `/ads?${range}&paidFrom=unreviewed` },
      { label: "Pembelian", href: "/purchases" },
      { label: "Pembelian lama", href: "/purchases/legacy" },
    ],
  });

  const payouts = num(counts.payouts);
  items.push({
    key: "tiktok_payouts",
    title: "Pencairan TikTok",
    detail:
      payouts > 0
        ? `${payouts} pencairan TikTok sebesar ${formatRupiah(num(counts.payout_amount))}, ${num(counts.payouts_personal)} sudah ditandai ke rekening pribadi pemilik. Pastikan yang masuk ke rekening pribadi sudah ditandai.`
        : "Tidak ada pencairan TikTok di bulan ini.",
    count: payouts,
    level: payouts > 0 ? "warning" : "ok",
    links: [{ label: "TikTok Keuangan", href: "/settings/integrations/tiktok/finance" }],
  });

  items.push({
    key: "manual_journals",
    title: "Top-up Biteship dan penarikan saldo",
    detail: "Catat dengan jurnal manual: isi cepat Top-up Saldo Biteship (dengan Dibayar dari) dan Penarikan saldo marketplace ke rekening pribadi.",
    count: 0,
    level: "info",
    links: [{ label: "Catat jurnal manual", href: "/accounting/journal/new" }],
  });

  return { month, label: monthLabel(month), items };
}

function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function dayLabel(day: string): string {
  return `${Number(day.slice(8, 10))} ${monthLabel(`${day.slice(0, 7)}-01`)}`;
}

/** The review of every reviewed month (October and November 2026) that is in the books and still open. */
export async function getMonthReviews(db: Database = defaultDb, now: Date = new Date()): Promise<MonthReview[]> {
  const booksStart = await getBooksStart(db as unknown as LedgerDatabase);
  const closed = (await db.execute(sql`select month::text as month from fiscal_periods where status = 'closed'`)) as unknown as { month: string }[];
  const closedMonths = new Set(closed.map((row) => row.month));
  const months = REVIEWED_MONTHS.filter((month) => month >= booksStart && !closedMonths.has(month));
  return Promise.all(months.map((month) => reviewMonth(db, month, booksStart, now)));
}
