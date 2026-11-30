import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { inReadCommitted } from "@ammari/accounting/ledger-write";
import { journalLinesProblems, type JournalLineDraft } from "@ammari/accounting";
import { ACCOUNTING_BOOKS_START, accounts, journalEntries, MARKETPLACE_CHANNEL_IDS, type AccountNormalBalance, type AccountType } from "@ammari/db/schema";
import { ATTACHMENT_MESSAGES, DEFAULT_CONTRIBUTION_DESCRIPTION } from "@/lib/attachments/rules";
import { ActionError, FieldError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database } from "@/lib/db";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { isBlankLineRow, MANUAL_JOURNAL_MESSAGES, MAX_LINE_AMOUNT, sideAmount, validateJournalLineRows, type ManualJournalLineInput } from "./manual-journal-input";
import { insertStaffJournal, mapJournalWriteError, OPENING_MESSAGES } from "./manual-journals";

// Saldo awal dan setoran modal barang (docs/plans/accounting.md §5.4, D-22; books-from-october.md §5,
// Q-3, session S6). The opening balance as of 30 Sep 2026 is zero: no journal can be dated before the
// books start (0056/0066 floor), so the page only states it. Anything that existed before the books
// start (the end of 2026-09-30 Jakarta, i.e. before 2026-09-30T17:00:00Z) is booked ON 1 Oct 2026 as an
// in-kind capital contribution: ONE kind='opening' journal dated the books start
// (journal_entries_opening_date_check, 0068; journal_entries_one_active_opening keeps it one), Dr each
// asset line / Cr 3-1001 Modal pemilik. It is an October transaction, never a 30 Sep balance.
//
// System-proposed lines, as of the end of 30 Sep 2026, at recorded cost (the owner checks and confirms
// each, and may correct its amount; its side stays):
//   1-1501 / 1-1502 / 1-1504 / 1-1506  the fabric, accessory, finished-goods and defect ledgers; a
//           legacy purchase counts on its purchased_at (the date rule legacy_raw_purchase dates it, Q-9),
//           and its void with it (a void of a purchase before the books posts nothing either);
//   1-1505  the cost of goods whose stock left before the cut-over for orders not shipped by then;
//   1-1503  per posted, not yet finished batch: its cost (fabric + accessories + cost lines) less
//           what was received and rejected before the cut-over;
//   2-1101 / 1-1601 / 1-1402  per purchase: value received (accepted + rejected, less returned
//           defects) less what was paid; a rest is utang, an over-payment an advance, or a claim
//           when the purchase was closed before the cut-over (D-13);
//   2-1102 / 2-1103 / 1-1601 / 1-1402  per posted batch and payee: cost lines less what was paid;
//           an over-payment is an advance, or a claim when production ended before the cut-over;
//   2-1201  paid web orders and manual orders at "to ship" not shipped by the cut-over;
//   2-1202  paid web orders cancelled before the cut-over whose refund was not recorded by then.
// The contribution takes the DEBIT proposals (contributionItems). Every credit of the journal is 3-1001,
// so a credit proposal (a liability, or a ledger below zero) is never part of it: the page lists those
// as "not included" for the accountant (a manual journal if real; none is expected, since nothing was
// bought on credit or sold before 1 Oct). Payments voided at any time are left out.
// Typed lines (each with a description): tools and equipment, Kas, Saldo Biteship and marketplace
// balances held on 30 Sep, debit only. Never a bank account (Bank Ammari opened 9 Oct, Q-12).
// Evidence (books-from-october.md §5 step 4, §6; S7): the post needs at least one attachment (the stock
// count photo, notas, the owner's list): the form's one file is the journal's attachment #1 in
// record_attachments (more are added later through "Tambah lampiran", S9). The written note stays.

/** The contribution journal's date, fixed by journal_entries_opening_date_check (0068): the books start. */
const OPENING_DATE = ACCOUNTING_BOOKS_START;
/** The end of 30 Sep 2026, Jakarta time. */
const CUTOVER_INSTANT = `${OPENING_DATE}T00:00:00+07:00`;

// Each movement counts on the date its posting rule dates it (plan §4): a goods-receipt movement on
// the receipt's own received_at (P1/P2/R2: a receipt entered on 5 Oct for goods received on 30 Sep
// belongs before the books, one entered on 30 Sep dated 2 Oct to October); every other movement on created_at
// (sales, adjustments, production consumption); defects on occurred_at (the reject's received_at).
// `m` is the movement; receipt rows find their header through the receipt item.
const RECEIPT_JOIN = sql.raw(`left join goods_receipt_items rgi on m.ref_type = 'goods_receipt' and rgi.id::text = m.ref_id left join goods_receipts rg on rg.id = rgi.goods_receipt_id`);
const FG_RECEIPT_JOIN = sql.raw(`left join goods_receipt_items rgi on m.ref_type = 'goods_receipt_item' and rgi.id::text = m.ref_id left join goods_receipts rg on rg.id = rgi.goods_receipt_id`);
const BEFORE_CUTOVER = sql`(case when rg.id is not null then rg.received_at < ${OPENING_DATE}::date else m.created_at < ${CUTOVER_INSTANT}::timestamptz end)`;
// Raw materials add the legacy purchases (rule legacy_raw_purchase): the purchase row on its
// purchased_at, its purchase_void row (`lo` = the legacy row it voids) on the same purchased_at.
const legacyJoin = (table: "fabric_stock_movements" | "accessory_movements") =>
  sql.raw(`left join ${table} lo on m.type = 'purchase_void' and lo.id = m.voids_movement_id and lo.type = 'purchase' and lo.ref_type <> 'goods_receipt'`);
const IS_LEGACY_PURCHASE = sql.raw(`(m.type = 'purchase' and m.ref_type <> 'goods_receipt')`);
const RAW_BEFORE_CUTOVER = sql`(case
  when ${IS_LEGACY_PURCHASE} then m.purchased_at < ${OPENING_DATE}::date
  when lo.id is not null then lo.purchased_at < ${OPENING_DATE}::date
  when rg.id is not null then rg.received_at < ${OPENING_DATE}::date
  else m.created_at < ${CUTOVER_INSTANT}::timestamptz end)`;

export const MIN_CONTRIBUTION_NOTE_LENGTH = 3;
export const MAX_CONTRIBUTION_NOTE_LENGTH = 500;
export const MIN_TYPED_MEMO_LENGTH = 3;
export const MAX_TYPED_MEMO_LENGTH = 200;
export const MAX_TYPED_LINES = 30;

export const OPENING_BALANCE_MESSAGES = {
  tooEarly: "Setoran modal barang baru bisa dibukukan mulai 1 Oktober 2026.",
  alreadyPosted: "Setoran modal barang sudah dibukukan. Balik dulu jurnal yang lama di Jurnal Umum untuk membukukan ulang.",
  unconfirmed: "Centang setiap baris usulan setelah Ibu memeriksanya.",
  proposalChanged: "Usulan berubah sejak halaman dibuka. Muat ulang halaman lalu periksa lagi.",
  proposalAmount: "Isi jumlah dengan bilangan bulat 0 atau lebih (tanpa koma).",
  nothingToPost: "Tidak ada barang atau saldo sebelum 1 Oktober 2026 untuk dibukukan.",
  noteRequired: `Catatan wajib diisi, ${MIN_CONTRIBUTION_NOTE_LENGTH} sampai ${MAX_CONTRIBUTION_NOTE_LENGTH} karakter: dasar nilainya, misalnya hasil hitung stok 30 September.`,
  typedDebitOnly: "Baris setoran modal barang hanya diisi di kolom nilai (debit).",
  typedMemoRequired: `Keterangan baris wajib diisi, ${MIN_TYPED_MEMO_LENGTH} sampai ${MAX_TYPED_MEMO_LENGTH} karakter.`,
  typedAccountNotAllowed: "Akun ini tidak bisa dipakai di setoran modal barang. Pilih akun aset (bukan rekening bank) atau akun beban.",
  tooManyLines: `Paling banyak ${MAX_TYPED_LINES} baris tambahan.`,
} as const;

export const OPENING_DESCRIPTION = "Setoran modal barang 1 Oktober 2026";

export interface OpeningProposal {
  /** Stable key the form sends back with the owner's confirmation. */
  key: string;
  accountCode: string;
  accountName: string;
  label: string;
  basis: string;
  /** Signed: positive = debit, negative = credit. */
  amount: number;
  supplierId: string | null;
  /** How many source rows make up the amount. */
  count: number;
  /** Of those, legacy purchases (raw materials only). */
  legacyCount: number;
  /** Where the source rows are listed. */
  links: { label: string; href: string }[];
}

export interface ContributionAccountChoice {
  code: string;
  name: string;
}

export interface ActiveOpening {
  id: string;
  entryNo: string;
  createdAt: Date;
}

export interface OpeningBalancePage {
  /** The debit proposals: what the contribution books. */
  items: OpeningProposal[];
  /** Credit proposals, never part of the contribution (see the header). */
  notIncluded: OpeningProposal[];
  typedAccounts: ContributionAccountChoice[];
  capitalAccount: ContributionAccountChoice;
  activeOpening: ActiveOpening | null;
  canPost: boolean;
}

type Row = Record<string, unknown>;

async function rows<T extends Row>(db: Database, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

const num = (value: unknown): number => Number(value ?? 0);

async function systemAccountNames(db: Database): Promise<Map<string, { code: string; name: string }>> {
  const list = await db.select({ systemKey: accounts.systemKey, code: accounts.code, name: sql<string>`${accounts.name}::text` }).from(accounts);
  return new Map(list.filter((row) => row.systemKey).map((row) => [row.systemKey as string, { code: row.code, name: row.name }]));
}

/** Every system proposal as of the cut-over (see the header). Zero amounts are left out. */
export async function proposeOpeningBalances(db: Database = defaultDb): Promise<OpeningProposal[]> {
  const system = await systemAccountNames(db);
  const account = (systemKey: string) => {
    const found = system.get(systemKey);
    if (!found) throw new Error(`chart of accounts has no system account ${systemKey}`);
    return found;
  };
  const proposals: OpeningProposal[] = [];
  const add = (
    key: string,
    systemKey: string,
    label: string,
    basis: string,
    amount: number,
    extra: { supplierId?: string | null; count?: number; legacyCount?: number; links?: OpeningProposal["links"] } = {},
  ) => {
    if (amount === 0) return;
    const target = account(systemKey);
    proposals.push({ key, accountCode: target.code, accountName: target.name, label, basis, amount, supplierId: extra.supplierId ?? null, count: extra.count ?? 0, legacyCount: extra.legacyCount ?? 0, links: extra.links ?? [] });
  };

  type LedgerRow = { amount: string; row_count: number; legacy_count: number };
  const rawLedger = (table: "fabric_stock_movements" | "accessory_movements") =>
    rows<LedgerRow>(
      db,
      sql`select coalesce(sum(m.value_amount), 0)::bigint as amount, (count(*) filter (where m.value_amount <> 0))::int as row_count,
        (count(*) filter (where ${IS_LEGACY_PURCHASE}))::int as legacy_count
      from ${sql.raw(table)} m ${RECEIPT_JOIN} ${legacyJoin(table)} where ${RAW_BEFORE_CUTOVER}`,
    );
  const [[fabric], [accessory], [finished], [defect]] = await Promise.all([
    rawLedger("fabric_stock_movements"),
    rawLedger("accessory_movements"),
    rows<LedgerRow>(
      db,
      sql`select coalesce(sum(m.value_amount), 0)::bigint as amount, (count(*) filter (where m.value_amount <> 0))::int as row_count, 0 as legacy_count
      from stock_movements m ${FG_RECEIPT_JOIN} where ${BEFORE_CUTOVER}`,
    ),
    rows<LedgerRow>(
      db,
      sql`select coalesce(sum(value_amount), 0)::bigint as amount, (count(*) filter (where value_amount <> 0))::int as row_count, 0 as legacy_count
      from defect_movements where occurred_at < ${OPENING_DATE}`,
    ),
  ]);
  const ledgerBasis = (row: LedgerRow | undefined, what: string) => {
    const legacy = num(row?.legacy_count);
    return `${num(row?.row_count)} mutasi ${what} sebelum 1 Okt 2026${legacy > 0 ? `, termasuk ${legacy} pembelian lama` : ""}, sebesar harga perolehan yang tercatat`;
  };
  const ledgerExtra = (row: LedgerRow | undefined, links: OpeningProposal["links"]) => ({ count: num(row?.row_count), legacyCount: num(row?.legacy_count), links });
  add("inventory.fabric", "inventory.fabric", "Persediaan kain", ledgerBasis(fabric, "stok kain"), num(fabric?.amount), ledgerExtra(fabric, [
    { label: "Pembelian lama kain", href: "/purchases/legacy?type=fabric" },
    { label: "Kain", href: "/fabrics" },
  ]));
  add("inventory.accessory", "inventory.accessory", "Persediaan aksesoris", ledgerBasis(accessory, "stok aksesoris"), num(accessory?.amount), ledgerExtra(accessory, [
    { label: "Pembelian lama aksesoris", href: "/purchases/legacy?type=accessory" },
    { label: "Aksesoris", href: "/accessories" },
  ]));
  add("inventory.finished_goods", "inventory.finished_goods", "Persediaan barang jadi", ledgerBasis(finished, "stok barang jadi"), num(finished?.amount), ledgerExtra(finished, [
    { label: "Stok barang jadi", href: "/stock" },
    { label: "Batch produksi", href: "/production" },
  ]));
  add("inventory.defect", "inventory.defect", "Persediaan barang cacat", ledgerBasis(defect, "barang cacat"), num(defect?.amount), ledgerExtra(defect, [{ label: "Stok", href: "/stock" }]));

  // Goods out of stock before the cut-over for orders not handed to the courier by then. A sale
  // and its cancel-return before the cut-over net to zero. "Handed over" mirrors S3/M1 (rules/sales.ts
  // recognitionDate and its "none" outcome): the app's shipped_at for web and manual orders; for
  // Shopee/TikTok the marketplace's own ship time (D-2, marketplace-import.md §19.3), and without one
  // the app's shipped_at, since the rule treats such an order shipped before the books start as
  // recognised before them (opening balances) and never relieves 1-1505 for it. The cut-over instant
  // is Jakarta midnight, so comparing instants equals comparing Jakarta dates.
  const [unshipped] = await rows<{ amount: string; order_count: number }>(
    db,
    sql`select coalesce(sum(net), 0)::bigint as amount, (count(*) filter (where net <> 0))::int as order_count from (
      select o.id, -sum(sm.value_amount) as net
      from stock_movements sm
      join order_items oi on oi.id::text = sm.ref_id
      join orders o on o.id = oi.order_id
      where sm.ref_type = 'order_item' and sm.type in ('sale', 'return') and sm.created_at < ${CUTOVER_INSTANT}::timestamptz
        and not coalesce(
          o.shipped_at is not null
          and (case when o.channel_id in (${sql.join(MARKETPLACE_CHANNEL_IDS.map((id) => sql`${id}`), sql`, `)}) then coalesce(o.marketplace_shipped_at, o.shipped_at) else o.shipped_at end) < ${CUTOVER_INSTANT}::timestamptz,
          false
        )
      group by o.id
    ) per_order`,
  );
  add("inventory.sold_not_shipped", "inventory.sold_not_shipped", "Barang terjual belum dikirim", `HPP ${num(unshipped?.order_count)} pesanan yang belum dikirim per 30 Sep 2026`, num(unshipped?.amount), {
    count: num(unshipped?.order_count),
    links: [{ label: "Pesanan", href: "/orders" }],
  });

  // Work in progress per batch still in production at the cut-over. A batch finished ("received")
  // or short-closed before the cut-over holds nothing (its rest was settled then, D-15); legacy
  // batches stocked at posting (before receipts existed) are left out.
  const [wip] = await rows<{ amount: string; batch_count: number }>(
    db,
    sql`with open_batches as (
      select pb.id from production_batches pb
      where pb.status = 'posted' and pb.posted_at < ${CUTOVER_INSTANT}::timestamptz
        -- Ended before the cut-over exactly as R3 dates the end (batchEndDate, Session 8): received or
        -- closed (the close before the cut-over), with no receipt and no return to the tailor on or
        -- after it. A batch closed in December but still receiving in January is open at the cut-over.
        and not (pb.receipt_status in ('received', 'closed')
          and (pb.receipt_status <> 'closed' or pb.closed_at < ${CUTOVER_INSTANT}::timestamptz)
          and not exists (select 1 from goods_receipts gr where gr.production_batch_id = pb.id and gr.received_at >= ${OPENING_DATE}::date)
          and not exists (select 1 from defect_movements dm join production_batch_items pbi on pbi.id = dm.production_batch_item_id
            left join defect_movements orig on orig.id = dm.reverses_movement_id
            where pbi.production_batch_id = pb.id and dm.occurred_at >= ${OPENING_DATE}::date
              and (dm.type = 'return_out' or (dm.type = 'reversal' and orig.type = 'return_out'))))
        and not exists (
          select 1 from production_batch_items pbi join stock_movements sm on sm.ref_type = 'production_batch_item' and sm.ref_id = pbi.id::text
          where pbi.production_batch_id = pb.id)
    ), per_batch as (
      select b.id,
        (select coalesce(-sum(f.value_amount), 0) from fabric_stock_movements f where f.ref_type = 'production_batch' and f.ref_id = b.id::text and f.created_at < ${CUTOVER_INSTANT}::timestamptz)
        + (select coalesce(-sum(a.value_amount), 0) from accessory_movements a where a.ref_type = 'production_batch' and a.ref_id = b.id::text and a.created_at < ${CUTOVER_INSTANT}::timestamptz)
        + (select coalesce(sum(c.total), 0) from production_batch_costs c where c.production_batch_id = b.id)
        - (select coalesce(sum(sm.value_amount), 0) from stock_movements sm
             join goods_receipt_items gri on gri.id::text = sm.ref_id
             join goods_receipts gr on gr.id = gri.goods_receipt_id
             join production_batch_items pbi on pbi.id = gri.production_batch_item_id
           where sm.type = 'production' and sm.ref_type = 'goods_receipt_item' and pbi.production_batch_id = b.id and gr.received_at < ${OPENING_DATE}::date)
        - (select coalesce(sum(dm.value_amount), 0) from defect_movements dm
             join production_batch_items pbi on pbi.id = dm.production_batch_item_id
             left join defect_movements orig on orig.id = dm.reverses_movement_id
           where pbi.production_batch_id = b.id and dm.occurred_at < ${OPENING_DATE}::date
             and (dm.type in ('reject', 'return_out') or (dm.type = 'reversal' and orig.type in ('reject', 'return_out'))))
        as amount
      from open_batches b
    )
    select coalesce(sum(amount), 0)::bigint as amount, (count(*) filter (where amount <> 0))::int as batch_count from per_batch`,
  );
  add("inventory.wip", "inventory.wip", "Barang dalam proses", `Sisa biaya ${num(wip?.batch_count)} batch produksi yang belum selesai per 30 Sep 2026`, num(wip?.amount), {
    count: num(wip?.batch_count),
    links: [{ label: "Batch produksi", href: "/production" }],
  });

  // Purchases (D-13): received (accepted + rejected, less defects returned to the supplier) less paid.
  const purchaseRows = await rows<{ supplier_id: string; supplier_name: string; purchase_no: string; closed_before: boolean; net: string }>(
    db,
    sql`with received as (
      select pi.purchase_id, sum(m.value_amount) as value from (
        select value_amount, ref_id from fabric_stock_movements where ref_type = 'goods_receipt' and type in ('purchase', 'purchase_void')
        union all
        select value_amount, ref_id from accessory_movements where ref_type = 'goods_receipt' and type in ('purchase', 'purchase_void')
      ) m
      join goods_receipt_items gri on gri.id::text = m.ref_id
      join goods_receipts gr on gr.id = gri.goods_receipt_id
      join purchase_items pi on pi.id = gri.purchase_item_id
      where gr.received_at < ${OPENING_DATE}::date
      group by pi.purchase_id
    ), defects as (
      select pi.purchase_id, sum(dm.value_amount) as value
      from defect_movements dm
      join purchase_items pi on pi.id = dm.purchase_item_id
      left join defect_movements orig on orig.id = dm.reverses_movement_id
      where dm.occurred_at < ${OPENING_DATE}::date
        and (dm.type in ('reject', 'return_out') or (dm.type = 'reversal' and orig.type in ('reject', 'return_out')))
      group by pi.purchase_id
    ), paid as (
      select purchase_id, sum(amount) as value from supplier_payments
      where purchase_id is not null and paid_at < ${OPENING_DATE} and voided_at is null
      group by purchase_id
    )
    select p.supplier_id, s.name::text as supplier_name, p.purchase_no,
      (p.closed_at is not null and p.closed_at < ${CUTOVER_INSTANT}::timestamptz and p.status = 'closed') as closed_before,
      (coalesce(r.value, 0) + coalesce(d.value, 0) - coalesce(pd.value, 0))::bigint as net
    from purchases p
    join suppliers s on s.id = p.supplier_id
    left join received r on r.purchase_id = p.id
    left join defects d on d.purchase_id = p.id
    left join paid pd on pd.purchase_id = p.id
    where coalesce(r.value, 0) + coalesce(d.value, 0) <> coalesce(pd.value, 0)
    order by s.name, p.purchase_no`,
  );

  // Production batches: service cost lines less payments, per payee (NULL = no supplier).
  // An over-payment is an advance while the batch is still in production, a claim once production
  // ended (received or short-closed) before the cut-over: the same position rule R3 applies
  // (packages/accounting/src/rules/production.ts, Session 8).
  const batchRows = await rows<{ supplier_id: string | null; supplier_name: string | null; ended_before: boolean; net: string }>(
    db,
    sql`select x.supplier_id, s.name::text as supplier_name,
      coalesce(bool_or(pb.receipt_status in ('received', 'closed')
        and (pb.receipt_status <> 'closed' or pb.closed_at < ${CUTOVER_INSTANT}::timestamptz)
        and not exists (select 1 from goods_receipts gr where gr.production_batch_id = pb.id and gr.received_at >= ${OPENING_DATE}::date)
        and not exists (select 1 from defect_movements dm join production_batch_items pbi on pbi.id = dm.production_batch_item_id
          left join defect_movements orig on orig.id = dm.reverses_movement_id
          where pbi.production_batch_id = pb.id and dm.occurred_at >= ${OPENING_DATE}::date
            -- Returns to the tailor and their reversals only, as batchEndDate (R3) reads them.
            and (dm.type = 'return_out' or (dm.type = 'reversal' and orig.type = 'return_out')))), false) as ended_before,
      sum(x.value)::bigint as net from (
      select c.production_batch_id as batch_id, c.supplier_id, c.total as value
      from production_batch_costs c join production_batches pb on pb.id = c.production_batch_id
      where pb.status = 'posted' and pb.posted_at < ${CUTOVER_INSTANT}::timestamptz
      union all
      select production_batch_id, supplier_id, -amount from supplier_payments
      where production_batch_id is not null and paid_at < ${OPENING_DATE} and voided_at is null
    ) x
    join production_batches pb on pb.id = x.batch_id
    left join suppliers s on s.id = x.supplier_id
    group by x.batch_id, x.supplier_id, s.name
    having sum(x.value) <> 0`,
  );

  // One line per (account, supplier): utang and advances by supplier.
  const bySupplier = new Map<string, { systemKey: string; supplierId: string | null; supplierName: string; amount: number; documents: number }>();
  const addSupplier = (systemKey: string, supplierId: string | null, supplierName: string, amount: number) => {
    const key = `${systemKey}:${supplierId ?? "none"}`;
    const current = bySupplier.get(key) ?? { systemKey, supplierId, supplierName, amount: 0, documents: 0 };
    current.amount += amount;
    current.documents += 1;
    bySupplier.set(key, current);
  };
  for (const row of purchaseRows) {
    const net = num(row.net);
    if (net > 0) addSupplier("payable.material_supplier", row.supplier_id, row.supplier_name, -net);
    else addSupplier(row.closed_before ? "receivable.supplier_claim" : "prepaid.purchase_advance", row.supplier_id, row.supplier_name, -net);
  }
  for (const row of batchRows) {
    const net = num(row.net);
    const name = row.supplier_name ?? "Tanpa pemasok";
    if (net > 0) addSupplier(row.supplier_id ? "payable.production_service" : "payable.no_supplier", row.supplier_id, name, -net);
    else addSupplier(row.ended_before ? "receivable.supplier_claim" : "prepaid.purchase_advance", row.supplier_id, name, -net);
  }
  const supplierLabels: Record<string, string> = {
    "payable.material_supplier": "Utang pemasok bahan",
    "payable.production_service": "Utang jasa produksi",
    "payable.no_supplier": "Utang jasa produksi tanpa pemasok",
    "prepaid.purchase_advance": "Uang muka pembelian",
    "receivable.supplier_claim": "Piutang klaim pemasok",
  };
  for (const [key, entry] of [...bySupplier.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    add(key, entry.systemKey, `${supplierLabels[entry.systemKey]}: ${entry.supplierName}`, `${entry.documents} dokumen, diterima dikurangi dibayar per 30 Sep 2026`, entry.amount, {
      supplierId: entry.supplierId,
      count: entry.documents,
      links: [
        { label: "Pesanan pembelian", href: "/purchases" },
        { label: "Batch produksi", href: "/production" },
      ],
    });
  }

  // Customer money held at the cut-over (D-1: revenue at handover to the courier).
  const [deposits] = await rows<{ checkout: string; checkout_count: number; manual: string; manual_count: number; refund: string; refund_count: number }>(
    db,
    sql`with held as (
      select o.id, o.total_amount, o.payment_status is not null as is_checkout,
        o.cancelled_at is not null and o.cancelled_at < ${CUTOVER_INSTANT}::timestamptz as cancelled_before,
        -- Refunded before the cut-over, dated as W4 dates it: a staff-recorded refund by its
        -- record_refund audit entry, a gateway refund/chargeback by the payment's updated_at; the
        -- amount is refunded_amount (a partial refund leaves the rest owed).
        (select coalesce(sum(p.refunded_amount), 0) from payments p
          where p.order_id = o.id and p.refunded_amount > 0 and (
            (p.status = 'refunded' and exists (
              select 1 from audit_log a where a.entity_type = 'order' and a.entity_id = o.id::text and a.action = 'record_refund' and a.created_at < ${CUTOVER_INSTANT}::timestamptz))
            or (p.status in ('partially_refunded', 'chargeback') and p.updated_at < ${CUTOVER_INSTANT}::timestamptz)))::bigint as refunded_before
      from orders o
      where (o.shipped_at is null or o.shipped_at >= ${CUTOVER_INSTANT}::timestamptz)
        and (
          (o.payment_status is not null and o.paid_at < ${CUTOVER_INSTANT}::timestamptz)
          or (o.payment_status is null and o.channel_id not in ('shopee', 'tiktok') and exists (
            select 1 from order_items oi join stock_movements sm on sm.ref_type = 'order_item' and sm.ref_id = oi.id::text
            where oi.order_id = o.id and sm.type = 'sale' and sm.created_at < ${CUTOVER_INSTANT}::timestamptz))
        )
    )
    select
      coalesce(sum(total_amount) filter (where is_checkout and not cancelled_before), 0)::bigint as checkout,
      (count(*) filter (where is_checkout and not cancelled_before))::int as checkout_count,
      coalesce(sum(total_amount) filter (where not is_checkout and not cancelled_before), 0)::bigint as manual,
      (count(*) filter (where not is_checkout and not cancelled_before))::int as manual_count,
      coalesce(sum(greatest(total_amount - refunded_before, 0)) filter (where is_checkout and cancelled_before), 0)::bigint as refund,
      (count(*) filter (where is_checkout and cancelled_before and total_amount > refunded_before))::int as refund_count
    from held`,
  );
  add(
    "liability.customer_deposit",
    "liability.customer_deposit",
    "Uang muka pelanggan",
    `${num(deposits?.checkout_count)} pesanan website sudah dibayar dan ${num(deposits?.manual_count)} pesanan manual siap kirim, belum dikirim per 30 Sep 2026`,
    -(num(deposits?.checkout) + num(deposits?.manual)),
    { count: num(deposits?.checkout_count) + num(deposits?.manual_count), links: [{ label: "Pesanan", href: "/orders" }] },
  );
  add(
    "liability.customer_refund",
    "liability.customer_refund",
    "Utang pengembalian dana pelanggan",
    `${num(deposits?.refund_count)} pesanan website dibatalkan setelah dibayar, refund belum dicatat per 30 Sep 2026`,
    -num(deposits?.refund),
    { count: num(deposits?.refund_count), links: [{ label: "Pesanan", href: "/orders" }] },
  );
  return proposals;
}

/** The debit proposals: what the 1 Oct contribution books (every credit is 3-1001). */
export function contributionItems(proposals: readonly OpeningProposal[]): OpeningProposal[] {
  return proposals.filter((proposal) => proposal.amount > 0);
}

/** Credit proposals (liabilities, or a ledger below zero): never part of the contribution. */
export function notIncludedItems(proposals: readonly OpeningProposal[]): OpeningProposal[] {
  return proposals.filter((proposal) => proposal.amount < 0);
}

export async function getActiveOpening(db: Database = defaultDb): Promise<ActiveOpening | null> {
  const [row] = await db
    .select({ id: journalEntries.id, entryNo: journalEntries.entryNo, createdAt: journalEntries.createdAt })
    .from(journalEntries)
    .where(and(eq(journalEntries.kind, "opening"), isNull(journalEntries.reversedByEntryId)))
    .limit(1);
  return row ?? null;
}

/** October's close blocker (§5 step 4): something existed before 1 Oct and no contribution is active. */
export async function isContributionPending(db: Database = defaultDb): Promise<boolean> {
  if (await getActiveOpening(db)) return false;
  return contributionItems(await proposeOpeningBalances(db)).length > 0;
}

export interface ContributionAccountInfo {
  isActive: boolean;
  isHeader: boolean;
  type: AccountType;
  normalBalance: AccountNormalBalance;
}

async function loadContributionAccountMap(db: Database): Promise<Map<string, ContributionAccountInfo>> {
  const list = await db.select({ code: accounts.code, isActive: accounts.isActive, isHeader: accounts.isHeader, type: accounts.type, normalBalance: accounts.normalBalance }).from(accounts);
  return new Map(list.map(({ code, ...info }) => [code, info]));
}

/** A typed line may debit an asset (never a bank account: Bank Ammari opened 9 Oct, Q-12; never a
 * contra account such as accumulated depreciation) or an expense the accountant classifies (a small
 * tool below the fixed-asset threshold). */
export function isContributionAccount(code: string, info: ContributionAccountInfo | undefined): boolean {
  if (!info || !info.isActive || info.isHeader) return false;
  if (info.type === "expense") return true;
  return info.type === "asset" && info.normalBalance === "debit" && !code.startsWith("1-12");
}

async function capitalAccount(db: Database): Promise<ContributionAccountChoice> {
  const [row] = await db.select({ code: accounts.code, name: sql<string>`${accounts.name}::text` }).from(accounts).where(eq(accounts.systemKey, "equity.owner_capital"));
  if (!row) throw new Error("chart of accounts has no equity.owner_capital account");
  return row;
}

export async function getOpeningBalancePage(db: Database = defaultDb, now: Date = new Date()): Promise<OpeningBalancePage> {
  const [proposals, accountMap, names, capital, activeOpening] = await Promise.all([
    proposeOpeningBalances(db),
    loadContributionAccountMap(db),
    db.select({ code: accounts.code, name: sql<string>`${accounts.name}::text` }).from(accounts).orderBy(accounts.sortOrder, accounts.code),
    capitalAccount(db),
    getActiveOpening(db),
  ]);
  const typedAccounts = names.filter((row) => isContributionAccount(row.code, accountMap.get(row.code)));
  return {
    items: contributionItems(proposals),
    notIncluded: notIncludedItems(proposals),
    typedAccounts,
    capitalAccount: capital,
    activeOpening,
    canPost: todayInJakarta(now) >= OPENING_DATE && activeOpening === null,
  };
}

export interface OpeningBalanceInput {
  /** One per contribution item: the owner's tick, the amount (as typed), and the amount the page
   * proposed, so a change in the data since then is caught, not silently confirmed. */
  proposals: { key: string; confirmed: boolean; amount: string; proposedAmount: number }[];
  /** Typed lines (debit only, a description each): tools, Kas, platform balances on 30 Sep. */
  lines: ManualJournalLineInput[];
  /** What the values are based on (also the 3-1001 line's memo). */
  note: string;
}

export interface OpeningBalanceResult {
  lines: JournalLineDraft[];
  /** The one credit, on 3-1001 Modal pemilik. */
  contributionTotal: number;
  note: string;
}

/** Builds the contribution's lines: each confirmed item and typed line as a debit, and their total as
 * the one credit on 3-1001 Modal pemilik. Pure. Throws FieldError on any problem. */
export function buildOpeningLines(
  items: readonly OpeningProposal[],
  input: OpeningBalanceInput,
  accountMap: ReadonlyMap<string, ContributionAccountInfo>,
  capitalAccountCode: string,
): OpeningBalanceResult {
  const answers = new Map(input.proposals.map((answer) => [answer.key, answer]));
  // The form must answer exactly the items computed now, at the amounts the page showed: a new,
  // vanished or re-valued one means the data changed since the page was opened (the proposals are
  // several statements; recomputing inside the write and comparing makes a mid-read change visible).
  if (answers.size !== items.length || items.some((item) => answers.get(item.key)?.proposedAmount !== item.amount)) {
    throw new FieldError("proposals", OPENING_BALANCE_MESSAGES.proposalChanged);
  }
  const lines: JournalLineDraft[] = [];
  for (const item of items) {
    const answer = answers.get(item.key)!;
    if (!answer.confirmed) throw new FieldError(`proposals.${item.key}`, OPENING_BALANCE_MESSAGES.unconfirmed);
    const amount = sideAmount(answer.amount);
    if (amount === null || amount > MAX_LINE_AMOUNT) throw new FieldError(`proposals.${item.key}`, OPENING_BALANCE_MESSAGES.proposalAmount);
    if (amount === 0) continue;
    lines.push({ accountCode: item.accountCode, debit: amount, credit: 0, memo: item.label, supplierId: item.supplierId });
  }

  if (input.lines.filter((row) => !isBlankLineRow(row)).length > MAX_TYPED_LINES) throw new FieldError("lines", OPENING_BALANCE_MESSAGES.tooManyLines);
  input.lines.forEach((row, index) => {
    if (isBlankLineRow(row)) return;
    const code = row.accountCode.trim();
    if (code !== "" && !isContributionAccount(code, accountMap.get(code))) throw new FieldError(`lines.${index}.accountCode`, OPENING_BALANCE_MESSAGES.typedAccountNotAllowed);
    if (row.credit.trim() !== "") throw new FieldError(`lines.${index}.debit`, OPENING_BALANCE_MESSAGES.typedDebitOnly);
    const memo = (row.memo ?? "").trim();
    if (memo.length < MIN_TYPED_MEMO_LENGTH || memo.length > MAX_TYPED_MEMO_LENGTH) throw new FieldError(`lines.${index}.memo`, OPENING_BALANCE_MESSAGES.typedMemoRequired);
  });
  lines.push(...validateJournalLineRows(input.lines, accountMap));

  const note = input.note.trim();
  if (note.length < MIN_CONTRIBUTION_NOTE_LENGTH || note.length > MAX_CONTRIBUTION_NOTE_LENGTH) throw new FieldError("note", OPENING_BALANCE_MESSAGES.noteRequired);

  const contributionTotal = lines.reduce((total, line) => total + line.debit, 0);
  if (contributionTotal === 0) throw new FieldError("lines", OPENING_BALANCE_MESSAGES.nothingToPost);
  lines.push({ accountCode: capitalAccountCode, debit: 0, credit: contributionTotal, memo: note });
  if (journalLinesProblems(lines).length > 0) throw new FieldError("lines", MANUAL_JOURNAL_MESSAGES.amount);
  return { lines, contributionTotal, note };
}

async function buildFromDatabase(input: OpeningBalanceInput, db: Database) {
  const [proposals, accountMap, capital] = await Promise.all([proposeOpeningBalances(db), loadContributionAccountMap(db), capitalAccount(db)]);
  const items = contributionItems(proposals);
  return { items, notIncluded: notIncludedItems(proposals), ...buildOpeningLines(items, input, accountMap, capital.code) };
}

/** Every rule as the data is now, before the attachment is stored (so a refused form leaves no
 * object behind); postOpeningBalance checks all of it again inside its transaction. */
export async function prevalidateOpeningBalance(input: OpeningBalanceInput, db: Database = defaultDb, now: Date = new Date()): Promise<void> {
  if (todayInJakarta(now) < OPENING_DATE) throw new ActionError(OPENING_BALANCE_MESSAGES.tooEarly);
  if (await getActiveOpening(db)) throw new ActionError(OPENING_BALANCE_MESSAGES.alreadyPosted);
  await buildFromDatabase(input, db);
}

/** "Bukukan setoran modal barang". Only from the books start, only while no active contribution
 * exists (the partial unique index journal_entries_one_active_opening is the backstop), and only into
 * an open October (the period-lock trigger). The proposals are recomputed inside the transaction. */
export async function postOpeningBalance(
  input: OpeningBalanceInput,
  file: StoredPrivateFile,
  actorStaffUserId: string,
  db: Database = defaultDb,
  now: Date = new Date(),
) {
  if (todayInJakarta(now) < OPENING_DATE) throw new ActionError(OPENING_BALANCE_MESSAGES.tooEarly);
  // At least one attachment (§5 step 4); the action refuses a missing file before storing anything.
  if (!file) throw new FieldError("attachment", ATTACHMENT_MESSAGES.required);
  try {
    return await inReadCommitted(db, async (tx) => {
      // Serialises two concurrent "Bukukan" clicks before either computes anything.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ammari.opening_balance'))`);
      if (await getActiveOpening(tx)) throw new ActionError(OPENING_BALANCE_MESSAGES.alreadyPosted);
      const { items, notIncluded, lines, contributionTotal, note } = await buildFromDatabase(input, tx);
      const { entry, fileRow, attachment } = await insertStaffJournal(tx, {
        kind: "opening",
        entryDate: OPENING_DATE,
        description: OPENING_DESCRIPTION,
        lines,
        file,
        fileDescription: DEFAULT_CONTRIBUTION_DESCRIPTION,
        actorStaffUserId,
      });
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "create_opening",
        entityType: "journal_entry",
        entityId: entry.id,
        after: {
          entry,
          proposals: items.map((item) => ({ ...item, confirmedAmount: input.proposals.find((answer) => answer.key === item.key)?.amount ?? null })),
          notIncluded,
          lines,
          contributionTotal,
          note,
          file: fileRow,
          attachment,
        },
      });
      return entry;
    });
  } catch (error) {
    if (error instanceof ActionError || error instanceof FieldError) throw error;
    mapJournalWriteError(error, { message: OPENING_MESSAGES.firstMonthClosed("Oktober 2026") });
  }
}
