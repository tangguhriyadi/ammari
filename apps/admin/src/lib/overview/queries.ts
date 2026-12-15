import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { channels, fabricColors, orderItems, orders, products, productTypes, productVariants, salesGoal } from "@ammari/db/schema";
import { addCalendarDays, jakartaDate, jakartaMidnight } from "@ammari/commerce/jakarta-day";
import { defaultDb, type Database } from "@/lib/db";
import { channelDisplayNameSql } from "@/lib/orders/channel-label";
import { goalCumulativeSeries, type CumulativePoint, type SeriesGranularity, type SeriesPoint } from "./charts";
import { computeGoalProgress, goalWindow, type GoalProgress, type SalesGoal } from "./goal";
import type { TimeRange } from "./period";
import {
  countedOrderSql,
  lineHppSql,
  orderOmzetSql,
  orderPlatformFeeMissingSql,
  orderPlatformFeeSql,
  orderWebShippingSubsidySql,
  platformFeeChannelListSql,
  refundOnlyRowsSql,
} from "./revenue-sql";

// Ringkasan aggregations (docs/plans/dashboard-overview.md §1, §3, §4, §7). Every money figure is
// cost/profit-adjacent data (D9): with `canViewProfit = false` it is not selected at all, so it can
// never reach a page payload, and the field is `null`. Callers pass the session's
// finance.view_profit, never a UI flag.

export interface ProfitOption {
  canViewProfit: boolean;
}

/** Window of "recent" sales for the average price per piece in the target tracker. */
const RECENT_DAYS = 30;

function toAmount(value: string | number | null | undefined): number {
  const amount = Number(value ?? 0);
  if (!Number.isSafeInteger(amount)) throw new Error("overview amount overflow");
  return amount;
}

/** `o.order_date` within a half-open range, as instants so orders_order_date_idx is used. */
function orderDateInRangeSql(range: TimeRange): SQL {
  return sql`o.order_date >= ${range.start.toISOString()}::timestamptz and o.order_date < ${range.end.toISOString()}::timestamptz`;
}

/** The counted orders of a range as a CTE body (`id`, `channel_id`, and when allowed `omzet`; with
 * `withFees` also `platform_fee`, `fee_missing` and `shipping_subsidy`). Only the tiles ask for the
 * fees: a CTE used twice is materialized with every column, so the breakdowns would pay for lookups
 * they never read. */
function countedOrdersCte(range: TimeRange, canViewProfit: boolean, { withFees = false }: { withFees?: boolean } = {}): SQL {
  const fees = withFees
    ? sql`, ${orderPlatformFeeSql()} as platform_fee, ${orderPlatformFeeMissingSql()} as fee_missing, ${orderWebShippingSubsidySql()} as shipping_subsidy`
    : sql``;
  const money = canViewProfit ? sql`, ${orderOmzetSql()} as omzet${fees}` : sql``;
  return sql`select o.id, o.channel_id${money}
    from ${orders} o
    where ${orderDateInRangeSql(range)} and ${countedOrderSql()}`;
}

/** CTE body: the range's refund-only refunds, one row each (revenue-sql.ts refundOnlyRowsSql, Q19). Dated
 * by refunded_at, not by the order date: each comes off the omzet of the range it was refunded in. */
function refundedCte(range: TimeRange): SQL {
  return refundOnlyRowsSql(range.start.toISOString(), range.end.toISOString());
}

/** The counted lines joined to their variant and product, as a FROM clause (needs `counted`). */
function typedLinesSql(): SQL {
  return sql`
    from ${orderItems} oi
    join counted c on c.id = oi.order_id
    join ${productVariants} v on v.sku = oi.sku
    join ${products} p on p.id = v.product_id`;
}

/**
 * CTEs `money_rows`, `lines`, `shares`, `allocated` (needs `counted` with omzet and `refunded`): each
 * counted order's omzet (voucher and partial refund included) spread over its lines by their share of
 * the order's goods value (D6): floor for every line, and the order's last line (by id) takes the
 * remainder, so any grouping of `allocated` adds up to the omzet tile to the rupiah. An order whose
 * lines are all Rp 0 gives its whole omzet to its last line. A refund-only amount of the range (Q19) is
 * spread over its order's lines the same way, as a negative omzet with 0 pieces (the goods stayed
 * sold). `allocated` has one row per line and money row: `sku`, `product_id`, `product_type_code`,
 * `qty`, `line_omzet`.
 */
function allocatedLinesCtes(): SQL {
  return sql`money_rows as (
      select c.id, c.omzet, false as is_refund from counted c
      union all
      select r.id, -sum(r.refund), true from refunded r group by r.id
    ),
    lines as (
      select oi.order_id, m.is_refund, oi.sku, case when m.is_refund then 0 else oi.qty end as qty, p.id as product_id, p.product_type_code, m.omzet,
             oi.qty::numeric * oi.unit_price as gross,
             sum(oi.qty::numeric * oi.unit_price) over by_row as order_gross,
             row_number() over (partition by oi.order_id, m.is_refund order by oi.id desc) = 1 as is_last
      from ${orderItems} oi
      join money_rows m on m.id = oi.order_id
      join ${productVariants} v on v.sku = oi.sku
      join ${products} p on p.id = v.product_id
      window by_row as (partition by oi.order_id, m.is_refund)
    ),
    shares as (
      select lines.*,
             case when order_gross = 0 then 0 else floor(omzet * gross / order_gross) end as floor_share
      from lines
    ),
    allocated as (
      select sku, product_id, product_type_code, qty,
             case when is_last then omzet - (sum(floor_share) over (partition by order_id, is_refund) - floor_share) else floor_share end as line_omzet
      from shares
    )`;
}

// ---------- KPI tiles ----------

export interface PeriodMoney {
  /** After refund-only money refunded in the range (Q19): see `refundOnly`. */
  omzet: number;
  /** Refund-only money (marketplace_refunds) refunded in the range, already taken off `omzet` (Q19). */
  refundOnly: number;
  hpp: number;
  labaKotor: number;
  /** laba kotor / omzet; null without omzet. */
  marginBps: number | null;
  /** omzet / orders, rounded; null without orders. */
  averageOrderAmount: number | null;
  /** Counted lines whose locked unit_cost is 0 (their stock had no value): HPP is incomplete. */
  linesWithoutCost: number;
  /** Sum of the counted orders' order_channel_fees (docs/plans/marketplace-import.md §9). */
  platformFee: number;
  /** "Laba setelah biaya platform": laba kotor - platformFee. No fee is ever estimated. */
  labaSetelahBiayaPlatform: number;
  platformFees: PlatformFeeSummary;
  /** "Subsidi ongkir situs": what Ammari covered of the counted web checkout orders' courier cost
   * (docs/plans/growth.md §4.1, owner answer A4). Not in either laba above; Laba bersih subtracts it. */
  webShippingSubsidy: number;
}

/** The fee side of the period, per channel that has platform fees at all (Shopee, TikTok Shop). */
export interface PlatformFeeSummary {
  /** Counted orders on a platform-fee channel. */
  marketplaceOrders: number;
  /** Of those, the ones without a single fee row: they add 0 ("Biaya platform belum lengkap"). */
  ordersWithoutFees: number;
  /** Only channels with counted orders, biggest fee first. */
  byChannel: { channelId: string; channelName: string; orders: number; ordersWithoutFees: number; platformFee: number }[];
}

export interface PeriodTotals {
  orders: number;
  pcs: number;
  /** By order date, for the "Batal: N, Retur: N" line; never part of the counts above. */
  cancelledOrders: number;
  returnedOrders: number;
  money: PeriodMoney | null;
}

type PeriodTotalsRow = {
  orders: number;
  pcs: string;
  cancelled_orders: number;
  returned_orders: number;
  omzet?: string;
  hpp?: string;
  lines_without_cost?: number;
  platform_fee?: string;
  web_shipping_subsidy?: string;
  refund_only?: string;
  fee_channels?: { channel_id: string; channel_name: string; orders: number; orders_without_fees: number; platform_fee: string }[];
};

export async function getPeriodTotals(range: TimeRange, { canViewProfit }: ProfitOption, db: Database = defaultDb): Promise<PeriodTotals> {
  const [row] = await db.execute<PeriodTotalsRow>(sql`
    with counted as (${countedOrdersCte(range, canViewProfit, { withFees: true })}),
    refunded as (${refundedCte(range)}),
    lines as (
      select sum(oi.qty)::bigint as pcs
        ${canViewProfit ? sql`, sum(${lineHppSql()})::bigint as hpp, count(*) filter (where oi.unit_cost = 0)::int as lines_without_cost` : sql``}
      from ${orderItems} oi
      join counted c on c.id = oi.order_id
    ),
    undone as (
      select count(*) filter (where o.status = 'cancelled')::int as cancelled_orders,
             count(*) filter (where o.status = 'returned')::int as returned_orders
      from ${orders} o
      where ${orderDateInRangeSql(range)} and o.status in ('cancelled', 'returned')
    )
    select (select count(*) from counted)::int as orders,
           coalesce(lines.pcs, 0)::text as pcs,
           undone.cancelled_orders,
           undone.returned_orders
           ${
             canViewProfit
               ? sql`, ((select coalesce(sum(counted.omzet), 0) from counted) - (select coalesce(sum(refunded.refund), 0) from refunded))::text as omzet,
                  (select coalesce(sum(refunded.refund), 0) from refunded)::text as refund_only,
                  coalesce(lines.hpp, 0)::text as hpp,
                  coalesce(lines.lines_without_cost, 0) as lines_without_cost,
                  (select coalesce(sum(counted.platform_fee), 0) from counted)::text as platform_fee,
                  (select coalesce(sum(counted.shipping_subsidy), 0) from counted)::text as web_shipping_subsidy,
                  (
                    select coalesce(json_agg(fc order by fc.platform_fee::bigint desc, fc.orders desc, fc.channel_id), '[]'::json)
                    from (
                      select c.channel_id, ${channelDisplayNameSql(sql`c.channel_id`, sql`ch.name`)} as channel_name, count(*)::int as orders,
                             count(*) filter (where c.fee_missing)::int as orders_without_fees, sum(c.platform_fee)::text as platform_fee
                      from counted c
                      join ${channels} ch on ch.id = c.channel_id
                      where c.channel_id in (${platformFeeChannelListSql()})
                      group by c.channel_id, ch.name
                    ) fc
                  ) as fee_channels`
               : sql``
           }
    from lines, undone
  `);
  if (!row) throw new Error("period totals query returned no row");

  const totals = { orders: row.orders, pcs: toAmount(row.pcs), cancelledOrders: row.cancelled_orders, returnedOrders: row.returned_orders };
  if (!canViewProfit) return { ...totals, money: null };
  const omzet = toAmount(row.omzet);
  const hpp = toAmount(row.hpp);
  const labaKotor = omzet - hpp;
  const platformFee = toAmount(row.platform_fee);
  const byChannel = (row.fee_channels ?? []).map((channel) => ({
    channelId: channel.channel_id,
    channelName: channel.channel_name,
    orders: channel.orders,
    ordersWithoutFees: channel.orders_without_fees,
    platformFee: toAmount(channel.platform_fee),
  }));
  return {
    ...totals,
    money: {
      omzet,
      refundOnly: toAmount(row.refund_only),
      hpp,
      labaKotor,
      marginBps: omzet > 0 ? Math.round((labaKotor * 10_000) / omzet) : null,
      averageOrderAmount: totals.orders > 0 ? Math.round(omzet / totals.orders) : null,
      linesWithoutCost: row.lines_without_cost ?? 0,
      platformFee,
      labaSetelahBiayaPlatform: labaKotor - platformFee,
      platformFees: {
        marketplaceOrders: byChannel.reduce((sum, channel) => sum + channel.orders, 0),
        ordersWithoutFees: byChannel.reduce((sum, channel) => sum + channel.ordersWithoutFees, 0),
        byChannel,
      },
      webShippingSubsidy: toAmount(row.web_shipping_subsidy),
    },
  };
}

// ---------- Per order (the monthly report's "Pesanan" sheet) ----------

export interface CountedOrderRow {
  orderNo: string;
  orderDate: Date;
  channelId: string;
  channelName: string;
  omzet: number;
  hpp: number;
  /** Lines of the order whose locked unit_cost is 0. */
  linesWithoutCost: number;
  platformFee: number;
  /** A marketplace order without a single fee row (its fee is unknown, not 0). */
  feeMissing: boolean;
  webShippingSubsidy: number;
  /** A refund-only row (Q19): the order's refund in the range as a negative omzet, dated by the
   * refund (`orderDate` holds refunded_at). No HPP, fee or subsidy: the goods stayed sold. */
  refundOnly: boolean;
}

type CountedOrderDbRow = {
  order_no: string;
  order_date: Date | string;
  channel_id: string;
  channel_name: string;
  omzet: string;
  hpp: string;
  lines_without_cost: number;
  platform_fee: string;
  fee_missing: boolean;
  shipping_subsidy: string;
  refund_only: boolean;
};

/** Every counted order of the range, oldest first, from the same CTE and fragments as
 * getPeriodTotals, plus one row per refund-only refund of the range (Q19, negative omzet, dated by
 * the refund): the rows add up to its omzet, HPP, platform fee and subsidy exactly. At most
 * `limit` rows (`truncated` says when more exist). Cost figures: finance.view_profit only. */
export async function listCountedOrders(range: TimeRange, limit: number, db: Database = defaultDb): Promise<{ rows: CountedOrderRow[]; truncated: boolean }> {
  const rows = await db.execute<CountedOrderDbRow>(sql`
    with counted as (${countedOrdersCte(range, true, { withFees: true })}),
    refunded as (${refundedCte(range)}),
    order_lines as (
      select oi.order_id, sum(${lineHppSql()})::bigint as hpp, count(*) filter (where oi.unit_cost = 0)::int as lines_without_cost
      from ${orderItems} oi
      join counted c on c.id = oi.order_id
      group by oi.order_id
    )
    select o.order_no, o.order_date, c.channel_id, ${channelDisplayNameSql(sql`c.channel_id`, sql`ch.name`)} as channel_name,
           c.omzet::text as omzet, coalesce(ol.hpp, 0)::text as hpp, coalesce(ol.lines_without_cost, 0) as lines_without_cost,
           c.platform_fee::text as platform_fee, c.fee_missing, c.shipping_subsidy::text as shipping_subsidy, false as refund_only
    from counted c
    join ${orders} o on o.id = c.id
    join ${channels} ch on ch.id = c.channel_id
    left join order_lines ol on ol.order_id = c.id
    union all
    select o.order_no, r.refunded_at, r.channel_id, ${channelDisplayNameSql(sql`r.channel_id`, sql`ch.name`)},
           (-r.refund)::text, '0', 0, '0', false, '0', true
    from refunded r
    join ${orders} o on o.id = r.id
    join ${channels} ch on ch.id = r.channel_id
    order by 2, 1
    limit ${limit + 1}
  `);
  return {
    rows: rows.slice(0, limit).map((row) => ({
      orderNo: row.order_no,
      orderDate: new Date(row.order_date),
      channelId: row.channel_id,
      channelName: row.channel_name,
      omzet: toAmount(row.omzet),
      hpp: toAmount(row.hpp),
      linesWithoutCost: row.lines_without_cost,
      platformFee: toAmount(row.platform_fee),
      feeMissing: row.fee_missing,
      webShippingSubsidy: toAmount(row.shipping_subsidy),
      refundOnly: row.refund_only,
    })),
    truncated: rows.length > limit,
  };
}

// ---------- Breakdowns ----------

export interface ChannelBreakdownRow {
  channelId: string;
  channelName: string;
  orders: number;
  pcs: number;
  omzet: number | null;
}

type ChannelRow = { channel_id: string; channel_name: string; orders: number; pcs: string; omzet?: string };

/** Per channel, from the order header, so it sums exactly to the omzet tile. Biggest first (by
 * omzet, or by orders without finance.view_profit). */
export async function getChannelBreakdown(range: TimeRange, { canViewProfit }: ProfitOption, db: Database = defaultDb): Promise<ChannelBreakdownRow[]> {
  const rows = await db.execute<ChannelRow>(sql`
    with counted as (${countedOrdersCte(range, canViewProfit)}),
    order_pcs as (
      select oi.order_id, sum(oi.qty)::bigint as pcs
      from ${orderItems} oi
      join counted c on c.id = oi.order_id
      group by oi.order_id
    ),
    by_channel as (
      select c.channel_id, count(*)::int as orders, coalesce(sum(order_pcs.pcs), 0)::bigint as pcs
             ${canViewProfit ? sql`, sum(c.omzet)::bigint as omzet` : sql``}
      from counted c
      left join order_pcs on order_pcs.order_id = c.id
      group by c.channel_id
    )${
      canViewProfit
        ? sql`,
    refunded as (${refundedCte(range)}),
    refunds_by_channel as (select channel_id, sum(refund)::bigint as refund from refunded group by channel_id),
    channel_rows as (
      -- Q19: a channel's refund-only money of the range comes off its omzet, even when it sold
      -- nothing in the range (a row with 0 orders), so the rows still add up to the omzet tile.
      select coalesce(b.channel_id, r.channel_id) as channel_id, coalesce(b.orders, 0) as orders, coalesce(b.pcs, 0) as pcs,
             coalesce(b.omzet, 0) - coalesce(r.refund, 0) as omzet
      from by_channel b full join refunds_by_channel r on r.channel_id = b.channel_id
    )`
        : sql`,
    channel_rows as (select * from by_channel)`
    }
    select x.channel_id, ${channelDisplayNameSql(sql`x.channel_id`, sql`ch.name`)} as channel_name, x.orders, x.pcs::text as pcs
           ${canViewProfit ? sql`, x.omzet::text as omzet` : sql``}
    from channel_rows x
    join ${channels} ch on ch.id = x.channel_id
    order by ${canViewProfit ? sql`x.omzet desc,` : sql``} x.orders desc, x.channel_id
  `);
  return rows.map((row) => ({
    channelId: row.channel_id,
    channelName: row.channel_name,
    orders: row.orders,
    pcs: toAmount(row.pcs),
    omzet: canViewProfit ? toAmount(row.omzet) : null,
  }));
}

/** D31: the counted orders' lines sold from defect stock (accounting Keputusan 31), shown as their own
 * "Penjualan barang cacat" line under the channel breakdown. Gross line amounts (qty × unit price), part
 * of the channel omzet above; the amount only with finance.view_profit. Null when nothing was sold. */
export interface DefectSalesSummary {
  orders: number;
  pcs: number;
  amount: number | null;
}

export async function getDefectSalesSummary(range: TimeRange, { canViewProfit }: ProfitOption, db: Database = defaultDb): Promise<DefectSalesSummary | null> {
  const [row] = await db.execute<{ orders: number; pcs: string; amount: string }>(sql`
    with counted as (${countedOrdersCte(range, false)})
    select count(distinct oi.order_id)::int as orders, coalesce(sum(oi.qty), 0)::bigint::text as pcs,
           coalesce(sum(oi.qty::bigint * oi.unit_price), 0)::bigint::text as amount
    from ${orderItems} oi
    join counted c on c.id = oi.order_id
    where oi.stock_source = 'defect'
  `);
  if (!row || row.orders === 0) return null;
  return { orders: row.orders, pcs: toAmount(row.pcs), amount: canViewProfit ? toAmount(row.amount) : null };
}

export interface ProductTypeBreakdownRow {
  productTypeCode: string;
  productTypeName: string;
  pcs: number;
  omzet: number | null;
}

type ProductTypeRow = { product_type_code: string; product_type_name: string; pcs: string; omzet?: string };

/** Per product type. Omzet is per order, but a type is per line: allocatedLinesCtes spreads it
 * (D6), so the rows add up to the omzet tile to the rupiah. */
export async function getProductTypeBreakdown(
  range: TimeRange,
  { canViewProfit }: ProfitOption,
  db: Database = defaultDb,
): Promise<ProductTypeBreakdownRow[]> {
  const rows = canViewProfit
    ? await db.execute<ProductTypeRow>(sql`
        with counted as (${countedOrdersCte(range, true)}),
        refunded as (${refundedCte(range)}),
        ${allocatedLinesCtes()}
        select t.code as product_type_code, t.name::text as product_type_name,
               sum(allocated.qty)::text as pcs, sum(allocated.line_omzet)::bigint::text as omzet
        from allocated
        join ${productTypes} t on t.code = allocated.product_type_code
        group by t.code, t.name
        order by sum(allocated.line_omzet) desc, t.code
      `)
    : await db.execute<ProductTypeRow>(sql`
        with counted as (${countedOrdersCte(range, false)})
        select t.code as product_type_code, t.name::text as product_type_name, sum(oi.qty)::text as pcs
        ${typedLinesSql()}
        join ${productTypes} t on t.code = p.product_type_code
        group by t.code, t.name
        order by sum(oi.qty) desc, t.code
      `);

  return rows.map((row) => ({
    productTypeCode: row.product_type_code,
    productTypeName: row.product_type_name,
    pcs: toAmount(row.pcs),
    omzet: canViewProfit ? toAmount(row.omzet) : null,
  }));
}

// ---------- Top products ----------

export type TopProductsRank = "pcs" | "omzet";

/** How many products "Produk terlaris" ranks, and how many variants each one lists. */
export const TOP_PRODUCTS_LIMIT = 10;
export const TOP_VARIANTS_PER_PRODUCT = 5;

export interface TopVariantRow {
  sku: string;
  colorName: string;
  size: string;
  pcs: number;
  omzet: number | null;
}

export interface TopProductRow {
  productId: string;
  productName: string;
  pcs: number;
  omzet: number | null;
  /** Best first, at most TOP_VARIANTS_PER_PRODUCT. */
  variants: TopVariantRow[];
  /** Variants sold beyond those listed. */
  moreVariants: number;
}

type TopProductSqlRow = {
  product_id: string;
  product_name: string;
  product_pcs: string;
  product_omzet?: string;
  sku: string;
  color_name: string;
  size: string;
  variant_pcs: string;
  variant_omzet?: string;
  variant_count: number;
};

/**
 * "Produk terlaris" (§4.2 chart 4): the top products of a range by pieces (or by omzet), each
 * with its best variants (colour + size). Omzet is the same per-line allocation as the product
 * types (D6), so a product's omzet is the sum of its variants'. Ranking by omzet needs
 * finance.view_profit; without it the rank is always pieces and no amount is selected.
 */
export async function getTopProducts(
  range: TimeRange,
  { canViewProfit, rank = "pcs" }: ProfitOption & { rank?: TopProductsRank },
  db: Database = defaultDb,
): Promise<TopProductRow[]> {
  const byOmzet = canViewProfit && rank === "omzet";
  const lines = canViewProfit
    ? sql`with counted as (${countedOrdersCte(range, true)}),
        refunded as (${refundedCte(range)}),
        ${allocatedLinesCtes()},
        variant_totals as (
          -- A SKU with only refund-only money in the range (0 pieces, negative omzet, Q19) is not a
          -- best seller: it stays out of this ranking (the totals and breakdowns still subtract it).
          select product_id, sku, sum(qty)::bigint as pcs, sum(line_omzet)::bigint as omzet
          from allocated
          group by product_id, sku
          having sum(qty) > 0
        )`
    : sql`with counted as (${countedOrdersCte(range, false)}),
        variant_totals as (
          select p.id as product_id, oi.sku, sum(oi.qty)::bigint as pcs
          ${typedLinesSql()}
          group by p.id, oi.sku
        )`;
  const productOrder = byOmzet ? sql`omzet desc, pcs desc` : canViewProfit ? sql`pcs desc, omzet desc` : sql`pcs desc`;
  const variantOrder = byOmzet ? sql`vt.omzet desc, vt.pcs desc` : canViewProfit ? sql`vt.pcs desc, vt.omzet desc` : sql`vt.pcs desc`;

  const rows = await db.execute<TopProductSqlRow>(sql`
    ${lines},
    product_totals as (
      select product_id, sum(pcs)::bigint as pcs ${canViewProfit ? sql`, sum(omzet)::bigint as omzet` : sql``},
             count(*)::int as variant_count
      from variant_totals
      group by product_id
      order by ${productOrder}, product_id
      limit ${TOP_PRODUCTS_LIMIT}
    ),
    ranked_variants as (
      select vt.*, row_number() over (partition by vt.product_id order by ${variantOrder}, vt.sku) as variant_rank
      from variant_totals vt
      join product_totals pt on pt.product_id = vt.product_id
    )
    select pt.product_id, p.name as product_name, pt.pcs::text as product_pcs,
           ${canViewProfit ? sql`pt.omzet::text as product_omzet, rv.omzet::text as variant_omzet,` : sql``}
           rv.sku, fc.name as color_name, v.size, rv.pcs::text as variant_pcs, pt.variant_count
    from product_totals pt
    join ${products} p on p.id = pt.product_id
    join ranked_variants rv on rv.product_id = pt.product_id and rv.variant_rank <= ${TOP_VARIANTS_PER_PRODUCT}
    join ${productVariants} v on v.sku = rv.sku
    join ${fabricColors} fc on fc.id = v.fabric_color_id
    order by ${byOmzet ? sql`pt.omzet desc, pt.pcs desc` : canViewProfit ? sql`pt.pcs desc, pt.omzet desc` : sql`pt.pcs desc`}, pt.product_id, rv.variant_rank
  `);

  const byProduct = new Map<string, TopProductRow>();
  for (const row of rows) {
    let product = byProduct.get(row.product_id);
    if (!product) {
      product = {
        productId: row.product_id,
        productName: row.product_name,
        pcs: toAmount(row.product_pcs),
        omzet: canViewProfit ? toAmount(row.product_omzet) : null,
        variants: [],
        moreVariants: 0,
      };
      byProduct.set(row.product_id, product);
    }
    product.variants.push({
      sku: row.sku,
      colorName: row.color_name,
      size: row.size,
      pcs: toAmount(row.variant_pcs),
      omzet: canViewProfit ? toAmount(row.variant_omzet) : null,
    });
    product.moreVariants = row.variant_count - product.variants.length;
  }
  return [...byProduct.values()];
}

// ---------- Sales over time ----------

export interface SeriesOptions extends ProfitOption {
  granularity: SeriesGranularity;
}

type SeriesRow = { bucket: string; orders: number; pcs: string; omzet?: string };

/**
 * Counted orders, pieces and omzet per Jakarta day or month of a range (§4.2 chart 1), only for
 * buckets with sales (fillSeries adds the zeros). The bucket is computed in the SELECT, never in
 * the WHERE, so the order_date range stays an index scan (§7).
 */
export async function getSalesSeries(range: TimeRange, { canViewProfit, granularity }: SeriesOptions, db: Database = defaultDb): Promise<SeriesPoint[]> {
  const bucket =
    granularity === "day"
      ? sql`(o.order_date at time zone 'Asia/Jakarta')::date`
      : sql`date_trunc('month', o.order_date at time zone 'Asia/Jakarta')::date`;
  const refundBucket =
    granularity === "day"
      ? sql`(r.refunded_at at time zone 'Asia/Jakarta')::date`
      : sql`date_trunc('month', r.refunded_at at time zone 'Asia/Jakarta')::date`;
  const rows = await db.execute<SeriesRow>(sql`
    with counted as (
      select o.id, ${bucket} as bucket ${canViewProfit ? sql`, ${orderOmzetSql()} as omzet` : sql``}
      from ${orders} o
      where ${orderDateInRangeSql(range)} and ${countedOrderSql()}
    ),
    order_pcs as (
      select oi.order_id, sum(oi.qty)::bigint as pcs
      from ${orderItems} oi
      join counted c on c.id = oi.order_id
      group by oi.order_id
    ),
    by_bucket as (
      select c.bucket, count(*)::int as orders, coalesce(sum(order_pcs.pcs), 0)::bigint as pcs
             ${canViewProfit ? sql`, sum(c.omzet)::bigint as omzet` : sql``}
      from counted c
      left join order_pcs on order_pcs.order_id = c.id
      group by c.bucket
    )${
      canViewProfit
        ? sql`,
    refunds_by_bucket as (
      -- Q19: refund-only money comes off the omzet of the day / month it was refunded in.
      select ${refundBucket} as bucket, sum(r.refund)::bigint as refund
      from (${refundedCte(range)}) r
      group by 1
    ),
    bucket_rows as (
      select coalesce(b.bucket, r.bucket) as bucket, coalesce(b.orders, 0) as orders, coalesce(b.pcs, 0) as pcs, coalesce(b.omzet, 0) - coalesce(r.refund, 0) as omzet
      from by_bucket b full join refunds_by_bucket r on r.bucket = b.bucket
    )`
        : sql`,
    bucket_rows as (select * from by_bucket)`
    }
    select x.bucket::text as bucket, x.orders, x.pcs::text as pcs
           ${canViewProfit ? sql`, x.omzet::text as omzet` : sql``}
    from bucket_rows x
    order by x.bucket
  `);
  return rows.map((row) => ({ key: row.bucket, orders: row.orders, pcs: toAmount(row.pcs), omzet: canViewProfit ? toAmount(row.omzet) : null }));
}

// ---------- Target tracker ----------

/** The one sales_goal row (migration 0039), or null if it is missing. */
export async function getSalesGoal(db: Database = defaultDb): Promise<SalesGoal | null> {
  const [row] = await db
    .select({ revenueTargetAmount: salesGoal.revenueTargetAmount, startDate: salesGoal.startDate })
    .from(salesGoal)
    .where(eq(salesGoal.id, 1));
  return row ?? null;
}

/** First-year progress (§2.3). Null without finance.view_profit: with the target known, even the
 * percentage reveals revenue (D9). */
export async function getGoalProgress(
  { canViewProfit, now = new Date() }: ProfitOption & { now?: Date },
  db: Database = defaultDb,
): Promise<GoalProgress | null> {
  if (!canViewProfit) return null;
  const goal = await getSalesGoal(db);
  const window = goal ? goalWindow(goal) : null;
  if (!goal || !window) return { state: "not_configured" };

  const today = jakartaDate(now);
  const goalStart = jakartaMidnight(window.startDate);
  if (goalStart.getTime() > now.getTime()) return computeGoalProgress(goal, today, 0, { omzet: 0, pcs: 0 });

  const goalEnd = new Date(Math.min(jakartaMidnight(addCalendarDays(window.endDate, 1)).getTime(), now.getTime()));
  const [toDate, recent] = await Promise.all([
    getPeriodTotals({ start: goalStart, end: goalEnd }, { canViewProfit: true }, db),
    getPeriodTotals({ start: jakartaMidnight(addCalendarDays(today, -(RECENT_DAYS - 1))), end: now }, { canViewProfit: true }, db),
  ]);
  if (!toDate.money || !recent.money) throw new Error("goal progress needs the money totals");
  return computeGoalProgress(goal, today, toDate.money.omzet, { omzet: recent.money.omzet, pcs: recent.pcs });
}

/** The target card's small chart (§2.3): cumulative omzet per month of the goal year against the
 * straight line to the target. Null without finance.view_profit, or before the year starts. */
export async function getGoalCumulative(
  { canViewProfit, now = new Date() }: ProfitOption & { now?: Date },
  db: Database = defaultDb,
): Promise<CumulativePoint[] | null> {
  if (!canViewProfit) return null;
  const goal = await getSalesGoal(db);
  const window = goal ? goalWindow(goal) : null;
  if (!goal || !window) return null;
  const goalStart = jakartaMidnight(window.startDate);
  if (goalStart.getTime() > now.getTime()) return null;

  const goalEnd = new Date(Math.min(jakartaMidnight(addCalendarDays(window.endDate, 1)).getTime(), now.getTime()));
  const months = await getSalesSeries({ start: goalStart, end: goalEnd }, { canViewProfit: true, granularity: "month" }, db);
  const monthlyOmzet = new Map(months.map((point) => [point.key, point.omzet ?? 0]));
  return goalCumulativeSeries(window, goal.revenueTargetAmount, monthlyOmzet, jakartaDate(now));
}
