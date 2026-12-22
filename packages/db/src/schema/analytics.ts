import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { checkIn } from "./columns";
import { orders } from "./orders";
import { products } from "./catalog";
import { bytea } from "./tiktok";

// First-party visitor analytics (docs/plans/visitor-analytics.md §2, §5). No IP, no User-Agent, no
// cookie id is ever stored: a visitor is `visitor_key`, HMAC-SHA256(today's salt, ip ‖ ua) cut to
// 16 bytes, and the salt is deleted once its Jakarta day is over, so two days can never be linked.
// Raw events and order attribution live 90 days (the daily retention job); the analytics_daily*
// rollups are kept indefinitely and hold counts only. Every `day` is the Asia/Jakarta date.
// Migration 0083 is expand-only: new tables and one permission row, nothing the previous release
// reads or writes.

export const ANALYTICS_EVENT_TYPES = ["page_view", "view_item", "add_to_cart", "begin_checkout"] as const;
export type AnalyticsEventType = (typeof ANALYTICS_EVENT_TYPES)[number];

/** The session's traffic source, from its FIRST page view only (owner answer 5): utm_source, else
 * the referrer host, else an in-app browser marker in the UA, else `direct` ("Langsung").
 * "Link in bio" is not a source: it is the separate `via_link_in_bio` dimension. */
export const ANALYTICS_SOURCES = ["google", "instagram", "tiktok", "facebook", "whatsapp", "shopee", "direct", "other"] as const;
export type AnalyticsSource = (typeof ANALYTICS_SOURCES)[number];

export const ANALYTICS_DEVICES = ["mobile", "tablet", "desktop"] as const;
export type AnalyticsDevice = (typeof ANALYTICS_DEVICES)[number];

export const ANALYTICS_BROWSERS = ["chrome", "safari", "samsung", "firefox", "edge", "instagram", "facebook", "tiktok", "other"] as const;
export type AnalyticsBrowser = (typeof ANALYTICS_BROWSERS)[number];

/** Pages beyond the per-day top list are summed under this path in analytics_daily_pages. */
export const ANALYTICS_OTHER_PAGES_PATH = "(lainnya)";

export const VISITOR_KEY_BYTES = 16;
export const ANALYTICS_SALT_BYTES = 32;
export const ANALYTICS_PATH_MAX = 200;
export const ANALYTICS_UTM_MAX = 100;
export const ANALYTICS_GEO_MAX = 80;

/** One row per Jakarta day; the ingest creates today's and deletes every older one (§2). Its data
 * is left out of pg_dump backups (deploy-prod/backup/pg-backup.sh). */
export const analyticsSalts = pgTable(
  "analytics_salts",
  {
    day: date("day", { mode: "string" }).primaryKey(),
    salt: bytea("salt").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [check("analytics_salts_salt_length_check", sql`octet_length(${table.salt}) = ${sql.raw(String(ANALYTICS_SALT_BYTES))}`)],
);

/** Raw beacon events, 90 days. Sessions are derived at query/rollup time (30-minute gap per
 * visitor_key), never stored. `product_id` has no FK so an insert stays a plain insert; readers
 * inner-join products. `source` is the event's own classification; only a session's first page
 * view's value is used. */
export const analyticsEvents = pgTable(
  "analytics_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    occurredAt: timestamp("occurred_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    day: date("day", { mode: "string" }).notNull(),
    visitorKey: bytea("visitor_key").notNull(),
    eventType: text("event_type").$type<AnalyticsEventType>().notNull(),
    path: text("path").notNull(),
    productId: uuid("product_id"),
    referrerHost: text("referrer_host"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    source: text("source").$type<AnalyticsSource>().notNull(),
    device: text("device").$type<AnalyticsDevice>().notNull(),
    browser: text("browser").$type<AnalyticsBrowser>().notNull(),
    country: text("country"),
    region: text("region"),
    city: text("city"),
  },
  (table) => [
    index("analytics_events_day_visitor_idx").on(table.day, table.visitorKey, table.occurredAt),
    index("analytics_events_occurred_at_brin").using("brin", table.occurredAt),
    check("analytics_events_visitor_key_length_check", sql`octet_length(${table.visitorKey}) = ${sql.raw(String(VISITOR_KEY_BYTES))}`),
    check("analytics_events_event_type_check", checkIn(table.eventType, ANALYTICS_EVENT_TYPES)),
    check("analytics_events_path_check", sql`left(${table.path}, 1) = '/' and char_length(${table.path}) <= ${sql.raw(String(ANALYTICS_PATH_MAX))}`),
    check(
      "analytics_events_product_id_check",
      sql`(${table.eventType} in ('view_item', 'add_to_cart')) = (${table.productId} is not null)`,
    ),
    check("analytics_events_referrer_host_check", sql`${table.referrerHost} is null or char_length(${table.referrerHost}) between 1 and 253`),
    check(
      "analytics_events_utm_check",
      sql`(${table.utmSource} is null or char_length(${table.utmSource}) between 1 and ${sql.raw(String(ANALYTICS_UTM_MAX))})
        and (${table.utmMedium} is null or char_length(${table.utmMedium}) between 1 and ${sql.raw(String(ANALYTICS_UTM_MAX))})
        and (${table.utmCampaign} is null or char_length(${table.utmCampaign}) between 1 and ${sql.raw(String(ANALYTICS_UTM_MAX))})`,
    ),
    check("analytics_events_source_check", checkIn(table.source, ANALYTICS_SOURCES)),
    check("analytics_events_device_check", checkIn(table.device, ANALYTICS_DEVICES)),
    check("analytics_events_browser_check", checkIn(table.browser, ANALYTICS_BROWSERS)),
    check(
      "analytics_events_geo_check",
      sql`(${table.country} is null or ${table.country} ~ '^[A-Z]{2}$')
        and (${table.region} is null or char_length(${table.region}) between 1 and ${sql.raw(String(ANALYTICS_GEO_MAX))})
        and (${table.city} is null or char_length(${table.city}) between 1 and ${sql.raw(String(ANALYTICS_GEO_MAX))})`,
    ),
  ],
);

/** The visitor key of the request that placed a web order (§4), so a paid order joins its
 * session's funnel and source. Deleted 90 days after placement with the raw events; `orders`
 * itself never holds the key. */
export const analyticsOrderAttribution = pgTable(
  "analytics_order_attribution",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    orderId: uuid("order_id")
      .notNull()
      .unique("analytics_order_attribution_order_id_key")
      .references(() => orders.id, { onDelete: "cascade" }),
    visitorKey: bytea("visitor_key").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    index("analytics_order_attribution_day_idx").on(table.day),
    index("analytics_order_attribution_placed_at_idx").on(table.placedAt),
    check("analytics_order_attribution_visitor_key_length_check", sql`octet_length(${table.visitorKey}) = ${sql.raw(String(VISITOR_KEY_BYTES))}`),
  ],
);

const count = (name: string) => integer(name).notNull();

/** One row per day: KPIs and the funnel (sessions reaching each step; purchase = a paid
 * attributed order, counted on the day it was placed). */
export const analyticsDaily = pgTable(
  "analytics_daily",
  {
    day: date("day", { mode: "string" }).primaryKey(),
    visitors: count("visitors"),
    sessions: count("sessions"),
    pageViews: count("page_views"),
    funnelViewItem: count("funnel_view_item"),
    funnelAddToCart: count("funnel_add_to_cart"),
    funnelBeginCheckout: count("funnel_begin_checkout"),
    /** Sessions with a paid purchase: the numerator of "Tingkat konversi" (÷ sessions). */
    funnelPurchase: count("funnel_purchase"),
    purchases: count("purchases"),
    purchaseRevenue: bigint("purchase_revenue", { mode: "number" }).notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "analytics_daily_counts_check",
      sql`${table.visitors} >= 0 and ${table.sessions} >= 0 and ${table.pageViews} >= 0 and ${table.funnelViewItem} >= 0
        and ${table.funnelAddToCart} >= 0 and ${table.funnelBeginCheckout} >= 0 and ${table.funnelPurchase} >= 0
        and ${table.purchases} >= 0 and ${table.purchaseRevenue} >= 0 and ${table.funnelPurchase} <= ${table.sessions}`,
    ),
  ],
);

export const analyticsDailyPages = pgTable(
  "analytics_daily_pages",
  {
    day: date("day", { mode: "string" }).notNull(),
    path: text("path").notNull(),
    pageViews: count("page_views"),
    visitors: count("visitors"),
  },
  (table) => [
    primaryKey({ name: "analytics_daily_pages_pkey", columns: [table.day, table.path] }),
    check(
      "analytics_daily_pages_check",
      sql`(${table.path} = ${sql.raw(`'${ANALYTICS_OTHER_PAGES_PATH}'`)} or (left(${table.path}, 1) = '/' and char_length(${table.path}) <= ${sql.raw(String(ANALYTICS_PATH_MAX))}))
        and ${table.pageViews} >= 0 and ${table.visitors} >= 0`,
    ),
  ],
);

export const analyticsDailyProducts = pgTable(
  "analytics_daily_products",
  {
    day: date("day", { mode: "string" }).notNull(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    views: count("views"),
    addToCarts: count("add_to_carts"),
    /** Pieces in paid attributed orders placed that day. */
    purchases: count("purchases"),
  },
  (table) => [
    primaryKey({ name: "analytics_daily_products_pkey", columns: [table.day, table.productId] }),
    index("analytics_daily_products_product_id_idx").on(table.productId),
    check("analytics_daily_products_counts_check", sql`${table.views} >= 0 and ${table.addToCarts} >= 0 and ${table.purchases} >= 0`),
  ],
);

export const analyticsDailySources = pgTable(
  "analytics_daily_sources",
  {
    day: date("day", { mode: "string" }).notNull(),
    source: text("source").$type<AnalyticsSource>().notNull(),
    /** The session entered on /links, or carried utm_medium=linkinbio ("Instagram (lewat link in bio)"). */
    viaLinkInBio: boolean("via_link_in_bio").notNull(),
    /** utm_campaign of the session's first page view; '' when none. */
    campaign: text("campaign").notNull(),
    sessions: count("sessions"),
    visitors: count("visitors"),
    purchases: count("purchases"),
    revenue: bigint("revenue", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ name: "analytics_daily_sources_pkey", columns: [table.day, table.source, table.viaLinkInBio, table.campaign] }),
    check("analytics_daily_sources_source_check", checkIn(table.source, ANALYTICS_SOURCES)),
    check(
      "analytics_daily_sources_check",
      sql`char_length(${table.campaign}) <= ${sql.raw(String(ANALYTICS_UTM_MAX))}
        and ${table.sessions} >= 0 and ${table.visitors} >= 0 and ${table.purchases} >= 0 and ${table.revenue} >= 0`,
    ),
  ],
);

export const analyticsDailyDevices = pgTable(
  "analytics_daily_devices",
  {
    day: date("day", { mode: "string" }).notNull(),
    device: text("device").$type<AnalyticsDevice>().notNull(),
    browser: text("browser").$type<AnalyticsBrowser>().notNull(),
    sessions: count("sessions"),
  },
  (table) => [
    primaryKey({ name: "analytics_daily_devices_pkey", columns: [table.day, table.device, table.browser] }),
    check("analytics_daily_devices_device_check", checkIn(table.device, ANALYTICS_DEVICES)),
    check("analytics_daily_devices_browser_check", checkIn(table.browser, ANALYTICS_BROWSERS)),
    check("analytics_daily_devices_sessions_check", sql`${table.sessions} >= 0`),
  ],
);

export const analyticsDailyLocations = pgTable(
  "analytics_daily_locations",
  {
    day: date("day", { mode: "string" }).notNull(),
    /** '' when Cloudflare sent no value ("Tidak diketahui"). */
    country: text("country").notNull(),
    region: text("region").notNull(),
    city: text("city").notNull(),
    sessions: count("sessions"),
  },
  (table) => [
    primaryKey({ name: "analytics_daily_locations_pkey", columns: [table.day, table.country, table.region, table.city] }),
    check(
      "analytics_daily_locations_check",
      sql`(${table.country} = '' or ${table.country} ~ '^[A-Z]{2}$')
        and char_length(${table.region}) <= ${sql.raw(String(ANALYTICS_GEO_MAX))}
        and char_length(${table.city}) <= ${sql.raw(String(ANALYTICS_GEO_MAX))}
        and ${table.sessions} >= 0`,
    ),
  ],
);
