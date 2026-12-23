import "server-only";
import { and, between, desc, eq, gte, lte, sql, type AnyColumn } from "drizzle-orm";
import { ANALYTICS_OTHER_PAGES_PATH as OTHER_PATH, analyticsDaily, analyticsDailyDevices, analyticsDailyLocations, analyticsDailyPages, analyticsDailyProducts, analyticsDailySources, products } from "@ammari/db/schema";
import { previewRollupDay } from "@ammari/commerce/analytics";
import { addCalendarDays, jakartaDate } from "@ammari/commerce/jakarta-day";
import { defaultDb, type Database, type Tx } from "@/lib/db";
import { BROWSER_LABELS, DEVICE_LABELS, fillDaily, funnelSteps, groupSources, locationLabel, pageLabel, shareRows, sumDaily, topWithRest, type DailyPoint, type DailyRow, type FunnelStep, type ShareRow, type SourceGroup, type SourceRow, type Totals } from "./metrics";
import { eachDay, type ResolvedVisitorRange } from "./range";
import { requireVisitorAnalyticsAccess } from "./access";

// "Pengunjung" loaders (docs/plans/visitor-analytics.md §6). Days before today come from the daily
// rollups; today has no rollup yet, so it is the rollup's own SQL run live and rolled back
// (previewRollupDay), which keeps one definition of a session, a source and a purchase.
// Every loader takes the staff session's permission through requireVisitorAnalyticsAccess: a figure
// is never read without analytics.view, whichever page or caller asks.

type Executor = Database | Tx;

/** The bounded part of each breakdown that is read per query; the page then shows its own top N. */
const PAGE_LIMIT = 200;
const PRODUCT_LIMIT = 100;
const LOCATION_LIMIT = 300;

const sumInt = (column: AnyColumn) => sql<number>`coalesce(sum(${column}), 0)::int`;

interface RangeRows {
  daily: DailyRow[];
  pages: { path: string; pageViews: number; visitors: number }[];
  products: { productId: string; name: string; views: number; addToCarts: number; purchases: number }[];
  sources: SourceRow[];
  devices: { device: string; browser: string; sessions: number }[];
  locations: { country: string; region: string; city: string; sessions: number }[];
}

/** One day range of rollup rows, aggregated in SQL so a 366-day range never pulls every page row. */
async function loadRangeRows(db: Executor, from: string, to: string): Promise<RangeRows> {
  const [daily, pages, productRows, sources, devices, locations] = await Promise.all([
    loadDailyRows(db, from, to),
    db
      .select({ path: analyticsDailyPages.path, pageViews: sumInt(analyticsDailyPages.pageViews), visitors: sumInt(analyticsDailyPages.visitors) })
      .from(analyticsDailyPages)
      .where(between(analyticsDailyPages.day, from, to))
      .groupBy(analyticsDailyPages.path)
      .orderBy(desc(sql`sum(${analyticsDailyPages.pageViews})`), analyticsDailyPages.path)
      .limit(PAGE_LIMIT),
    db
      .select({
        productId: analyticsDailyProducts.productId,
        name: products.name,
        views: sumInt(analyticsDailyProducts.views),
        addToCarts: sumInt(analyticsDailyProducts.addToCarts),
        purchases: sumInt(analyticsDailyProducts.purchases),
      })
      .from(analyticsDailyProducts)
      .innerJoin(products, eq(products.id, analyticsDailyProducts.productId))
      .where(between(analyticsDailyProducts.day, from, to))
      .groupBy(analyticsDailyProducts.productId, products.name)
      .orderBy(desc(sql`sum(${analyticsDailyProducts.views})`), desc(sql`sum(${analyticsDailyProducts.purchases})`), products.name)
      .limit(PRODUCT_LIMIT),
    db
      .select({
        source: analyticsDailySources.source,
        viaLinkInBio: analyticsDailySources.viaLinkInBio,
        campaign: analyticsDailySources.campaign,
        sessions: sumInt(analyticsDailySources.sessions),
        visitors: sumInt(analyticsDailySources.visitors),
        purchases: sumInt(analyticsDailySources.purchases),
        revenue: sql<number>`coalesce(sum(${analyticsDailySources.revenue}), 0)::bigint`.mapWith(Number),
      })
      .from(analyticsDailySources)
      .where(between(analyticsDailySources.day, from, to))
      .groupBy(analyticsDailySources.source, analyticsDailySources.viaLinkInBio, analyticsDailySources.campaign),
    db
      .select({ device: analyticsDailyDevices.device, browser: analyticsDailyDevices.browser, sessions: sumInt(analyticsDailyDevices.sessions) })
      .from(analyticsDailyDevices)
      .where(between(analyticsDailyDevices.day, from, to))
      .groupBy(analyticsDailyDevices.device, analyticsDailyDevices.browser),
    db
      .select({ country: analyticsDailyLocations.country, region: analyticsDailyLocations.region, city: analyticsDailyLocations.city, sessions: sumInt(analyticsDailyLocations.sessions) })
      .from(analyticsDailyLocations)
      .where(between(analyticsDailyLocations.day, from, to))
      .groupBy(analyticsDailyLocations.country, analyticsDailyLocations.region, analyticsDailyLocations.city)
      .orderBy(desc(sql`sum(${analyticsDailyLocations.sessions})`))
      .limit(LOCATION_LIMIT),
  ]);
  return { daily, pages, products: productRows, sources, devices, locations };
}

async function loadDailyRows(db: Executor, from: string, to: string): Promise<DailyRow[]> {
  const rows = await db
    .select({
      day: analyticsDaily.day,
      visitors: analyticsDaily.visitors,
      sessions: analyticsDaily.sessions,
      pageViews: analyticsDaily.pageViews,
      funnelViewItem: analyticsDaily.funnelViewItem,
      funnelAddToCart: analyticsDaily.funnelAddToCart,
      funnelBeginCheckout: analyticsDaily.funnelBeginCheckout,
      funnelPurchase: analyticsDaily.funnelPurchase,
      purchases: analyticsDaily.purchases,
      purchaseRevenue: analyticsDaily.purchaseRevenue,
    })
    .from(analyticsDaily)
    .where(and(gte(analyticsDaily.day, from), lte(analyticsDaily.day, to)))
    .orderBy(analyticsDaily.day);
  return rows;
}

function emptyRangeRows(): RangeRows {
  return { daily: [], pages: [], products: [], sources: [], devices: [], locations: [] };
}

/** The rows of `[from, to]`: rollups for the days before today, the live preview for today. Yesterday
 * has no rollup between midnight and the first hourly run, so it is previewed too while its row is
 * missing (otherwise it would read as zero). */
async function loadRows(from: string, to: string, today: string, now: Date): Promise<RangeRows> {
  const yesterday = addCalendarDays(today, -1);
  const rolledTo = to < today ? to : yesterday;
  const rolled = from <= rolledTo ? await loadRangeRows(defaultDb, from, rolledTo) : emptyRangeRows();
  const liveDays: string[] = [];
  if (from <= yesterday && to >= yesterday && !rolled.daily.some((row) => row.day === yesterday)) liveDays.push(yesterday);
  if (from <= today && to >= today) liveDays.push(today);
  const parts = [rolled];
  // One at a time: previews hold an advisory lock anyway.
  for (const day of liveDays) parts.push(await previewRollupDay(defaultDb, day, (tx) => loadRangeRows(tx, day, day), now));
  return {
    daily: parts.flatMap((part) => part.daily),
    pages: parts.flatMap((part) => part.pages),
    products: parts.flatMap((part) => part.products),
    sources: parts.flatMap((part) => part.sources),
    devices: parts.flatMap((part) => part.devices),
    locations: parts.flatMap((part) => part.locations),
  };
}

export interface PageRow {
  path: string;
  label: string;
  pageViews: number;
  visitors: number;
}

export interface ProductRow {
  productId: string;
  name: string;
  views: number;
  addToCarts: number;
  /** Pieces in paid orders. */
  purchases: number;
}

export interface VisitorReport {
  totals: Totals;
  previous: Totals;
  /** Whether any day of the range has a rollup row (or live data): false means "Belum ada data". */
  hasData: boolean;
  daily: DailyPoint[];
  /** First day of `daily`: before the range's own first day when the range is short. */
  chartFromDate: string;
  funnel: FunnelStep[];
  pages: PageRow[];
  products: ProductRow[];
  sources: SourceGroup[];
  devices: ShareRow[];
  browsers: ShareRow[];
  locations: ShareRow[];
}

/** The daily chart covers at least this many days. */
export const CHART_MIN_DAYS = 7;
export const TOP_PAGES = 10;
export const TOP_PRODUCTS = 10;
export const TOP_LOCATIONS = 10;

function sumKeyed<T>(rows: readonly T[], key: (row: T) => string, add: (target: T, row: T) => void): T[] {
  const merged = new Map<string, T>();
  for (const row of rows) {
    const existing = merged.get(key(row));
    if (existing) add(existing, row);
    else merged.set(key(row), { ...row });
  }
  return [...merged.values()];
}

/** The whole page's data. Requires analytics.view (checked here as well as in the page). */
export async function loadVisitorReport(resolved: ResolvedVisitorRange, now: Date = new Date()): Promise<VisitorReport> {
  await requireVisitorAnalyticsAccess();
  const today = jakartaDate(now);
  const [rows, previousRows] = await Promise.all([
    loadRows(resolved.fromDate, resolved.toDate, today, now),
    loadRows(resolved.previousFromDate, resolved.previousToDate, today, now).then((loaded) => loaded.daily),
  ]);
  const totals = sumDaily(rows.daily);
  // One or two points are not a line: a short range is drawn with the days before it as context.
  const chartFrom = addCalendarDays(resolved.toDate, -(CHART_MIN_DAYS - 1)) < resolved.fromDate ? addCalendarDays(resolved.toDate, -(CHART_MIN_DAYS - 1)) : resolved.fromDate;
  const contextRows = chartFrom < resolved.fromDate ? await loadDailyRows(defaultDb, chartFrom, addCalendarDays(resolved.fromDate, -1)) : [];

  const pages = sumKeyed(
    rows.pages,
    (row) => row.path,
    (target, row) => {
      target.pageViews += row.pageViews;
      target.visitors += row.visitors;
    },
  )
    // The rollup's "(lainnya)" bucket is the sum of many small pages, not a page: it goes last.
    .sort((a, b) => Number(a.path === OTHER_PATH) - Number(b.path === OTHER_PATH) || b.pageViews - a.pageViews || a.path.localeCompare(b.path))
    .slice(0, TOP_PAGES)
    .map((row) => ({ ...row, label: pageLabel(row.path) }));

  const productRows = sumKeyed(
    rows.products,
    (row) => row.productId,
    (target, row) => {
      target.views += row.views;
      target.addToCarts += row.addToCarts;
      target.purchases += row.purchases;
    },
  )
    .sort((a, b) => b.views - a.views || b.purchases - a.purchases || a.name.localeCompare(b.name))
    .slice(0, TOP_PRODUCTS);

  return {
    totals,
    previous: sumDaily(previousRows),
    hasData: rows.daily.some((row) => row.sessions > 0 || row.pageViews > 0),
    daily: fillDaily(eachDay(chartFrom, resolved.toDate), [...contextRows, ...rows.daily]),
    chartFromDate: chartFrom,
    funnel: funnelSteps(totals),
    pages,
    products: productRows,
    sources: groupSources(rows.sources),
    devices: shareRows(rows.devices.map((row) => ({ key: row.device, label: DEVICE_LABELS[row.device as keyof typeof DEVICE_LABELS] ?? row.device, sessions: row.sessions }))),
    browsers: shareRows(rows.devices.map((row) => ({ key: row.browser, label: BROWSER_LABELS[row.browser as keyof typeof BROWSER_LABELS] ?? row.browser, sessions: row.sessions }))),
    locations: topWithRest(
      shareRows([
        ...rows.locations.map((row) => ({ key: `${row.country}|${row.region}|${row.city}`, label: locationLabel(row), sessions: row.sessions })),
        // Locations beyond the per-query cut-off, so the shares are of ALL sessions, not of the kept rows.
        { key: "__rest", label: "Lainnya", sessions: Math.max(0, totals.sessions - rows.locations.reduce((sum, row) => sum + row.sessions, 0)) },
      ].filter((entry) => entry.sessions > 0)),
      TOP_LOCATIONS,
    ),
  };
}


