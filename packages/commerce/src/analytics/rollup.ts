import "server-only";
import { sql } from "drizzle-orm";
import { ANALYTICS_OTHER_PAGES_PATH, ORDER_PAYMENT_STATUSES } from "@ammari/db/schema";
import type { Database, Tx } from "../db";
import { errorLogFields } from "../errors";
import { addCalendarDays, isCalendarDate, jakartaDate } from "../jakarta-day";

// The visitor-analytics daily rollup (docs/plans/visitor-analytics.md §5.3), run hourly by the internal
// cron service through apps/web's `POST /api/internal/analytics/rollup`. `rollupDay` rebuilds ONE Jakarta
// day's analytics_daily* rows from the raw events and the order attribution rows, in one transaction:
// it deletes that day's rollup rows, then one INSERT ... SELECT statement (data-modifying CTEs sharing
// the session CTEs) writes them again. So it is idempotent: a re-run replaces, never adds.
//
// - A session is one visitor_key's run of events with no gap over 30 minutes (lag()); never stored raw.
//   Events carry the visitor key of their own Jakarta day, so a session crossing midnight is two.
// - A session's source, campaign, link-in-bio flag, device, browser and location come from its FIRST
//   PAGE VIEW (owner answer 5); a session with no page view falls back to its first event.
// - A purchase is an attributed order that is paid (`paid_at` set, a paid-like payment status) and was
//   PLACED on that day (owner answer 7), joined to the visitor's latest session that began before the
//   order was placed. An order with no such session still counts in the day's purchases and revenue
//   (analytics_daily) but in no source row and not in funnel_purchase.
// - Bounded output: top 500 pages (the rest summed as "(lainnya)"), top 50 campaigns a day (the rest
//   "(lainnya)"), products only when they exist (inner join; the beacon's product id is free text).

/** Orders whose money was received. Same set as the payment state machine's order-level "paid-like". */
export const ANALYTICS_PAID_ORDER_STATUSES = ["paid", "refunded", "partially_refunded", "chargeback"] as const satisfies readonly (typeof ORDER_PAYMENT_STATUSES)[number][];

export const SESSION_GAP_MINUTES = 30;
export const ROLLUP_TOP_PAGES = 500;
export const ROLLUP_TOP_CAMPAIGNS = 50;
/** Raw events are deleted at 90 days; a rollup of a day with less raw data would be wrong. */
export const ROLLUP_MAX_DAY_AGE = 88;
/** Payments can arrive a day or more later, so the last days are recomputed (plan §4). */
export const ROLLUP_RECOMPUTE_DAYS = 3;

export class RollupDayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RollupDayError";
  }
}

const OTHER = ANALYTICS_OTHER_PAGES_PATH;

/** Rebuilds one day's rollup rows. Throws RollupDayError for a malformed, future or too-old day. */
export async function rollupDay(db: Database, day: string, now: Date = new Date()): Promise<void> {
  assertRollupDay(day, now);
  await db.transaction((tx) => rebuildDay(tx, day));
}

function assertRollupDay(day: string, now: Date): void {
  if (!isCalendarDate(day)) throw new RollupDayError("not a calendar date");
  const today = jakartaDate(now);
  if (day > today) throw new RollupDayError("day is in the future");
  if (day < addCalendarDays(today, -ROLLUP_MAX_DAY_AGE)) throw new RollupDayError(`day is more than ${ROLLUP_MAX_DAY_AGE} days old; its raw events may be gone`);
}

class PreviewDone extends Error {}

/** The admin "Hari ini" view (docs/plans/visitor-analytics.md §6): today has no rollup yet, and the rollup
 * SQL is the one definition of a session, a source and a purchase. So this runs it inside a transaction,
 * lets `read` select the rebuilt rows through that same transaction, and rolls everything back: nothing
 * is persisted, and the numbers can never disagree with what tomorrow's rollup will store. */
export async function previewRollupDay<T>(db: Database, day: string, read: (tx: Tx) => Promise<T>, now: Date = new Date()): Promise<T> {
  assertRollupDay(day, now);
  let result: { value: T } | undefined;
  try {
    await db.transaction(async (tx) => {
      // Previews serialize: concurrent rebuilds of one day take the same primary keys in an order the
      // single statement does not fix, which could deadlock. Released when the transaction ends.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('analytics_preview'))`);
      await rebuildDay(tx, day);
      result = { value: await read(tx) };
      throw new PreviewDone();
    });
  } catch (error) {
    if (!(error instanceof PreviewDone)) throw error;
  }
  if (!result) throw new Error("analytics preview ended without a result");
  return result.value;
}

async function rebuildDay(tx: Tx, day: string): Promise<void> {
  const paidStatuses = sql.join(
    ANALYTICS_PAID_ORDER_STATUSES.map((status) => sql`${status}`),
    sql`, `,
  );
  const gap = sql.raw(`interval '${SESSION_GAP_MINUTES} minutes'`);

  for (const table of ["analytics_daily", "analytics_daily_pages", "analytics_daily_products", "analytics_daily_sources", "analytics_daily_devices", "analytics_daily_locations"]) {
    await tx.execute(sql`delete from ${sql.identifier(table)} where day = ${day}::date`);
  }
  await tx.execute(sql`
    with ev as (
      select e.id, e.visitor_key, e.occurred_at, e.event_type, e.path, e.product_id, e.utm_medium, e.utm_campaign,
             e.source, e.device, e.browser, e.country, e.region, e.city,
             case when lag(e.occurred_at) over w is null or e.occurred_at - lag(e.occurred_at) over w > ${gap} then 1 else 0 end as starts
      from analytics_events e
      where e.day = ${day}::date
      window w as (partition by e.visitor_key order by e.occurred_at, e.id)
    ), numbered as (
      select ev.*, sum(starts) over (partition by visitor_key order by occurred_at, id) as sno from ev
    ), sess_raw as (
      select visitor_key, sno,
             min(occurred_at) as start_at,
             bool_or(event_type = 'view_item') as has_view,
             bool_or(event_type = 'add_to_cart') as has_atc,
             bool_or(event_type = 'begin_checkout') as has_bc,
             (array_agg(source order by (event_type <> 'page_view'), occurred_at, id))[1] as source,
             (array_agg(path order by (event_type <> 'page_view'), occurred_at, id))[1] as first_path,
             (array_agg(utm_medium order by (event_type <> 'page_view'), occurred_at, id))[1] as first_medium,
             (array_agg(utm_campaign order by (event_type <> 'page_view'), occurred_at, id))[1] as campaign,
             (array_agg(device order by (event_type <> 'page_view'), occurred_at, id))[1] as device,
             (array_agg(browser order by (event_type <> 'page_view'), occurred_at, id))[1] as browser,
             (array_agg(country order by (event_type <> 'page_view'), occurred_at, id))[1] as country,
             (array_agg(region order by (event_type <> 'page_view'), occurred_at, id))[1] as region,
             (array_agg(city order by (event_type <> 'page_view'), occurred_at, id))[1] as city
      from numbered
      group by visitor_key, sno
    ), campaign_rank as (
      select campaign, row_number() over (order by count(*) desc, campaign) as rn
      from sess_raw where campaign is not null group by campaign
    ), sess as (
      select s.visitor_key, s.sno, s.start_at, s.has_view, s.has_atc, s.has_bc, s.source, s.device, s.browser,
             (coalesce(s.first_path = '/links', false) or coalesce(s.first_medium = 'linkinbio', false)) as via_link_in_bio,
             case when s.campaign is null then '' when r.rn <= ${ROLLUP_TOP_CAMPAIGNS} then s.campaign else ${OTHER} end as campaign,
             coalesce(s.country, '') as country, coalesce(s.region, '') as region, coalesce(s.city, '') as city
      from sess_raw s left join campaign_rank r on r.campaign = s.campaign
    ), paid as (
      select a.order_id, a.visitor_key, a.placed_at, o.total_amount
      from analytics_order_attribution a
      join orders o on o.id = a.order_id
      where a.day = ${day}::date and o.paid_at is not null and o.payment_status in (${paidStatuses})
    ), paid_session as (
      select p.order_id, p.total_amount, s.visitor_key as s_key, s.sno as s_no
      from paid p
      left join lateral (
        select s.visitor_key, s.sno from sess s
        where s.visitor_key = p.visitor_key and s.start_at <= p.placed_at
        order by s.start_at desc limit 1
      ) s on true
    ), page_stats as (
      select path, count(*) as pv, count(distinct visitor_key) as vis from ev where event_type = 'page_view' group by path
    ), page_ranked as (
      select path, pv, vis, row_number() over (order by pv desc, path) as rn from page_stats
    ), product_events as (
      select product_id,
             count(*) filter (where event_type = 'view_item') as views,
             count(*) filter (where event_type = 'add_to_cart') as add_to_carts
      from ev where product_id is not null group by product_id
    ), product_pieces as (
      select v.product_id, sum(oi.qty) as pieces
      from paid p
      join order_items oi on oi.order_id = p.order_id
      join product_variants v on v.sku = oi.sku
      group by v.product_id
    ), product_keys as (
      select product_id from product_events union select product_id from product_pieces
    ), ins_daily as (
      insert into analytics_daily (day, visitors, sessions, page_views, funnel_view_item, funnel_add_to_cart, funnel_begin_checkout,
                                   funnel_purchase, purchases, purchase_revenue, computed_at)
      select ${day}::date,
             (select count(distinct visitor_key) from ev),
             (select count(*) from sess),
             (select count(*) from ev where event_type = 'page_view'),
             (select count(*) from sess where has_view),
             (select count(*) from sess where has_atc),
             (select count(*) from sess where has_bc),
             (select count(distinct (s_key, s_no)) from paid_session where s_no is not null),
             (select count(*) from paid),
             (select coalesce(sum(total_amount), 0) from paid),
             now()
      returning 1
    ), ins_pages as (
      insert into analytics_daily_pages (day, path, page_views, visitors)
      select ${day}::date, path, pv, vis from page_ranked where rn <= ${ROLLUP_TOP_PAGES}
      union all
      select ${day}::date, ${OTHER}, sum(pv),
             (select count(distinct e.visitor_key) from ev e where e.event_type = 'page_view' and e.path in (select path from page_ranked where rn > ${ROLLUP_TOP_PAGES}))
      from page_ranked where rn > ${ROLLUP_TOP_PAGES} having count(*) > 0
      returning 1
    ), ins_products as (
      insert into analytics_daily_products (day, product_id, views, add_to_carts, purchases)
      select ${day}::date, k.product_id, coalesce(pe.views, 0), coalesce(pe.add_to_carts, 0), coalesce(pp.pieces, 0)
      from product_keys k
      join products pr on pr.id = k.product_id
      left join product_events pe on pe.product_id = k.product_id
      left join product_pieces pp on pp.product_id = k.product_id
      returning 1
    ), ins_sources as (
      insert into analytics_daily_sources (day, source, via_link_in_bio, campaign, sessions, visitors, purchases, revenue)
      select ${day}::date, g.source, g.via_link_in_bio, g.campaign, g.sessions, g.visitors, coalesce(b.purchases, 0), coalesce(b.revenue, 0)
      from (
        select source, via_link_in_bio, campaign, count(*) as sessions, count(distinct visitor_key) as visitors
        from sess group by source, via_link_in_bio, campaign
      ) g
      left join (
        select s.source, s.via_link_in_bio, s.campaign, count(*) as purchases, sum(p.total_amount) as revenue
        from paid_session p join sess s on s.visitor_key = p.s_key and s.sno = p.s_no
        group by s.source, s.via_link_in_bio, s.campaign
      ) b on b.source = g.source and b.via_link_in_bio = g.via_link_in_bio and b.campaign = g.campaign
      returning 1
    ), ins_devices as (
      insert into analytics_daily_devices (day, device, browser, sessions)
      select ${day}::date, device, browser, count(*) from sess group by device, browser
      returning 1
    ), ins_locations as (
      insert into analytics_daily_locations (day, country, region, city, sessions)
      select ${day}::date, country, region, city, count(*) from sess group by country, region, city
      returning 1
    )
    select (select count(*) from ins_daily) as daily, (select count(*) from ins_pages) as pages, (select count(*) from ins_products) as products,
           (select count(*) from ins_sources) as sources, (select count(*) from ins_devices) as devices, (select count(*) from ins_locations) as locations
  `);
}

export interface RollupSummary {
  days: string[];
  failed: { day: string }[];
  saltsDeleted: number;
}

/** The cron run: today minus 3 days through yesterday, then yesterday's (and older) salts. A failing
 * day is logged by name/code and reported; the other days and the salt delete still run. */
export async function runAnalyticsRollup(db: Database, now: Date = new Date()): Promise<RollupSummary> {
  const today = jakartaDate(now);
  const summary: RollupSummary = { days: [], failed: [], saltsDeleted: 0 };
  for (let back = ROLLUP_RECOMPUTE_DAYS; back >= 1; back -= 1) {
    const day = addCalendarDays(today, -back);
    try {
      await rollupDay(db, day, now);
      summary.days.push(day);
    } catch (error) {
      console.error("[analytics] rollup failed; other days still run", { day, ...errorLogFields(error) });
      summary.failed.push({ day });
    }
  }
  // The ingest deletes older salts when it creates today's; this is the backstop for a quiet night.
  // Only once the new day has begun, so a salt is never deleted before its day is over.
  try {
    const deleted = await db.execute(sql`delete from analytics_salts where day < ${today}::date returning day`);
    summary.saltsDeleted = deleted.length;
  } catch (error) {
    console.error("[analytics] old salt delete failed", errorLogFields(error));
    summary.failed.push({ day: "salts" });
  }
  return summary;
}
