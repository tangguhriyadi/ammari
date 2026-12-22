import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { checkoutOrderValues, insertOrder, insertProductVariant } from "@ammari/db/test-fixtures";
import {
  analyticsDaily,
  analyticsDailyDevices,
  analyticsDailyLocations,
  analyticsDailyPages,
  analyticsDailyProducts,
  analyticsDailySources,
  analyticsEvents,
  analyticsOrderAttribution,
  analyticsSalts,
  orderItems,
} from "@ammari/db/schema";
import { CRON_JOBS } from "../maintenance/lock";
import { ANALYTICS_PAID_ORDER_STATUSES, ROLLUP_MAX_DAY_AGE, RollupDayError, previewRollupDay, rollupDay, runAnalyticsRollup } from "./rollup";

// docs/plans/visitor-analytics.md §5.3, §9: the rollup is idempotent, derives 30-minute sessions per
// visitor key, takes a session's source from its first page view, counts a purchase on the day its
// order was placed, and refuses a day whose raw data may be gone.

const DAY = "2026-12-20"; // Jakarta day; 00:00 WIB = 2026-12-19T17:00Z
const NOW = new Date("2026-12-23T03:00:00Z");
const at = (hhmm: string, day = DAY) => new Date(`${day}T${hhmm}:00+07:00`);
const key = () => randomBytes(16);

type EventInput = Partial<typeof analyticsEvents.$inferInsert> & { visitorKey: Buffer; occurredAt: Date };

function event(input: EventInput): typeof analyticsEvents.$inferInsert {
  return {
    day: DAY,
    eventType: "page_view",
    path: "/",
    source: "direct",
    device: "mobile",
    browser: "chrome",
    ...input,
  };
}

async function load(tx: TestTx) {
  const [daily] = await tx.select().from(analyticsDaily).where(eq(analyticsDaily.day, DAY));
  return {
    daily,
    pages: await tx.select().from(analyticsDailyPages).where(eq(analyticsDailyPages.day, DAY)),
    products: await tx.select().from(analyticsDailyProducts).where(eq(analyticsDailyProducts.day, DAY)),
    sources: await tx.select().from(analyticsDailySources).where(eq(analyticsDailySources.day, DAY)),
    devices: await tx.select().from(analyticsDailyDevices).where(eq(analyticsDailyDevices.day, DAY)),
    locations: await tx.select().from(analyticsDailyLocations).where(eq(analyticsDailyLocations.day, DAY)),
  };
}

describe("rollupDay", () => {
  test("sessions split at a 30-minute gap; the day's counts and funnel follow", async () => {
    await withRollback(async (tx) => {
      const { product } = await insertProductVariant(tx);
      const a = key();
      const b = key();
      await tx.insert(analyticsEvents).values([
        event({ visitorKey: a, occurredAt: at("09:00"), path: "/products", source: "instagram" }),
        event({ visitorKey: a, occurredAt: at("09:10"), path: `/products/x`, eventType: "view_item", productId: product.id }),
        event({ visitorKey: a, occurredAt: at("09:40"), path: "/products/x", eventType: "add_to_cart", productId: product.id }), // 30 min after: same session
        event({ visitorKey: a, occurredAt: at("10:11"), path: "/", source: "direct" }), // 31 min gap: a second session
        event({ visitorKey: b, occurredAt: at("09:05"), path: "/", source: "google" }),
        event({ visitorKey: b, occurredAt: at("09:06"), path: "/checkout", eventType: "begin_checkout" }),
      ]);

      await rollupDay(tx, DAY, NOW);
      const { daily, pages, products } = await load(tx);

      expect(daily).toMatchObject({ visitors: 2, sessions: 3, pageViews: 3, funnelViewItem: 1, funnelAddToCart: 1, funnelBeginCheckout: 1, funnelPurchase: 0, purchases: 0, purchaseRevenue: 0 });
      expect(Object.fromEntries(pages.map((row) => [row.path, [row.pageViews, row.visitors]]))).toEqual({ "/": [2, 2], "/products": [1, 1] });
      expect(products).toEqual([{ day: DAY, productId: product.id, views: 1, addToCarts: 1, purchases: 0 }]);
    });
  });

  test("a session's source, campaign and link-in-bio flag come from its first page view only", async () => {
    await withRollback(async (tx) => {
      const a = key();
      const b = key();
      const c = key();
      await tx.insert(analyticsEvents).values([
        // a: lands from Instagram on /links; a later event with another source changes nothing.
        event({ visitorKey: a, occurredAt: at("09:00"), path: "/links", source: "instagram", utmCampaign: "bio" }),
        event({ visitorKey: a, occurredAt: at("09:01"), path: "/", source: "google", utmCampaign: "other" }),
        // b: utm_medium=linkinbio on a product page counts as via link in bio.
        event({ visitorKey: b, occurredAt: at("09:00"), path: "/products", source: "instagram", utmMedium: "linkinbio" }),
        // c: no page view in the session (resumed idle): the first event decides.
        event({ visitorKey: c, occurredAt: at("09:00"), eventType: "begin_checkout", path: "/checkout", source: "direct", country: "ID", region: "West Java", city: "Bandung" }),
      ]);

      await rollupDay(tx, DAY, NOW);
      const { sources, locations, devices } = await load(tx);
      const rows = Object.fromEntries(sources.map((row) => [`${row.source}|${row.viaLinkInBio}|${row.campaign}`, row.sessions]));
      expect(rows).toEqual({ "instagram|true|bio": 1, "instagram|true|": 1, "direct|false|": 1 });
      expect(locations).toEqual(expect.arrayContaining([{ day: DAY, country: "ID", region: "West Java", city: "Bandung", sessions: 1 }, { day: DAY, country: "", region: "", city: "", sessions: 2 }]));
      expect(devices).toEqual([{ day: DAY, device: "mobile", browser: "chrome", sessions: 3 }]);
    });
  });

  test("a paid attributed order counts on the day it was placed, joined to the placing session", async () => {
    await withRollback(async (tx) => {
      const { variant, product } = await insertProductVariant(tx);
      const visitor = key();
      await tx.insert(analyticsEvents).values([
        event({ visitorKey: visitor, occurredAt: at("09:00"), source: "instagram", utmCampaign: "ramadan" }),
        event({ visitorKey: visitor, occurredAt: at("09:05"), eventType: "begin_checkout", path: "/checkout" }),
      ]);
      const placed = (hhmm: string, day = DAY) => ({ ...checkoutOrderValues(), createdAt: at(hhmm, day), orderDate: at(hhmm, day) });
      const paidOrder = await insertOrder(tx, { ...placed("09:07"), paymentStatus: "paid", status: "to_ship", paidAt: at("09:09"), totalAmount: 300_000, subtotalAmount: 300_000, shippingAmount: 0 });
      await tx.insert(orderItems).values({ orderId: paidOrder.id, sku: variant.sku, qty: 2, unitPrice: 150_000, unitCost: 0 });
      const unpaid = await insertOrder(tx, placed("09:08"));
      // Paid the next day, placed on DAY: still DAY's purchase. Placed the day before: not DAY's.
      const paidLater = await insertOrder(tx, { ...placed("09:08"), paymentStatus: "paid", status: "to_ship", paidAt: at("08:00", "2026-12-21"), totalAmount: 100_000, subtotalAmount: 100_000, shippingAmount: 0 });
      const placedBefore = await insertOrder(tx, { ...placed("09:08", "2026-12-19"), paymentStatus: "paid", status: "to_ship", paidAt: at("09:09", "2026-12-19"), totalAmount: 50_000, subtotalAmount: 50_000, shippingAmount: 0 });
      await tx.insert(analyticsOrderAttribution).values([
        { orderId: paidOrder.id, visitorKey: visitor, day: DAY, placedAt: at("09:07") },
        { orderId: unpaid.id, visitorKey: visitor, day: DAY, placedAt: at("09:08") },
        { orderId: paidLater.id, visitorKey: visitor, day: DAY, placedAt: at("09:08") },
        { orderId: placedBefore.id, visitorKey: visitor, day: "2026-12-19", placedAt: at("09:08", "2026-12-19") },
      ]);

      await rollupDay(tx, DAY, NOW);
      const { daily, sources, products } = await load(tx);
      expect(daily).toMatchObject({ sessions: 1, funnelBeginCheckout: 1, funnelPurchase: 1, purchases: 2, purchaseRevenue: 400_000 });
      expect(sources).toEqual([{ day: DAY, source: "instagram", viaLinkInBio: false, campaign: "ramadan", sessions: 1, visitors: 1, purchases: 2, revenue: 400_000 }]);
      expect(products).toEqual([{ day: DAY, productId: product.id, views: 0, addToCarts: 0, purchases: 2 }]);
    });
  });

  test("an order with no session counts in the day's purchases only", async () => {
    await withRollback(async (tx) => {
      const order = await insertOrder(tx, { ...checkoutOrderValues(), createdAt: at("09:00"), orderDate: at("09:00"), paymentStatus: "paid", status: "to_ship", paidAt: at("09:01"), totalAmount: 80_000, subtotalAmount: 80_000, shippingAmount: 0 });
      await tx.insert(analyticsOrderAttribution).values({ orderId: order.id, visitorKey: key(), day: DAY, placedAt: at("09:00") });
      await rollupDay(tx, DAY, NOW);
      const { daily, sources } = await load(tx);
      expect(daily).toMatchObject({ sessions: 0, funnelPurchase: 0, purchases: 1, purchaseRevenue: 80_000 });
      expect(sources).toEqual([]);
    });
  });

  test("is idempotent: a re-run replaces the day, never adds, and picks up late events", async () => {
    await withRollback(async (tx) => {
      const a = key();
      await tx.insert(analyticsEvents).values(event({ visitorKey: a, occurredAt: at("09:00") }));
      await rollupDay(tx, DAY, NOW);
      const first = await load(tx);
      await rollupDay(tx, DAY, NOW);
      const second = await load(tx);
      expect({ ...second.daily, computedAt: null }).toEqual({ ...first.daily, computedAt: null });
      expect(second.pages).toEqual(first.pages);
      expect(second.sources).toEqual(first.sources);

      await tx.insert(analyticsEvents).values(event({ visitorKey: key(), occurredAt: at("10:00"), path: "/about" }));
      await rollupDay(tx, DAY, NOW);
      expect((await load(tx)).daily).toMatchObject({ visitors: 2, sessions: 2, pageViews: 2 });
    });
  });

  test("a day with no events still gets a zero row, so the page knows it was computed", async () => {
    await withRollback(async (tx) => {
      await rollupDay(tx, DAY, NOW);
      const { daily, pages } = await load(tx);
      expect(daily).toMatchObject({ visitors: 0, sessions: 0, pageViews: 0, purchases: 0, purchaseRevenue: 0 });
      expect(pages).toEqual([]);
    });
  });

  test("bounds what the beacon can inflate: unknown products are dropped, extra campaigns are merged", async () => {
    await withRollback(async (tx) => {
      const rows = Array.from({ length: 52 }, (_, index) =>
        event({ visitorKey: key(), occurredAt: at("09:00"), utmCampaign: `c${String(index).padStart(2, "0")}` }),
      );
      // The first campaigns get two sessions each so they rank first; the last two have one.
      const extra = Array.from({ length: 50 }, (_, index) => event({ visitorKey: key(), occurredAt: at("09:00"), utmCampaign: `c${String(index).padStart(2, "0")}` }));
      await tx.insert(analyticsEvents).values([
        ...rows,
        ...extra,
        event({ visitorKey: key(), occurredAt: at("09:00"), eventType: "view_item", path: "/products/ghost", productId: randomUUID() }),
      ]);
      await rollupDay(tx, DAY, NOW);
      const { sources, products } = await load(tx);
      expect(products).toEqual([]);
      const campaigns = sources.map((row) => row.campaign);
      expect(campaigns.filter((name) => name !== "" && name !== "(lainnya)")).toHaveLength(50);
      expect(sources.find((row) => row.campaign === "(lainnya)")?.sessions).toBe(2);
    });
  });

  test("refuses a malformed, future or too-old day, and leaves existing rollups alone", async () => {
    await withRollback(async (tx) => {
      await rollupDay(tx, DAY, NOW);
      await expect(rollupDay(tx, "2026-02-30", NOW)).rejects.toBeInstanceOf(RollupDayError);
      await expect(rollupDay(tx, "2026-12-24", NOW)).rejects.toBeInstanceOf(RollupDayError);
      await expect(rollupDay(tx, "2026-09-01", NOW)).rejects.toBeInstanceOf(RollupDayError);
      expect((await load(tx)).daily).toBeDefined();
      // The boundary day itself is allowed.
      await expect(rollupDay(tx, "2026-09-26", NOW)).resolves.toBeUndefined();
      expect(ROLLUP_MAX_DAY_AGE).toBe(88);
    });
  });
});

describe("previewRollupDay", () => {
  test("returns what the rollup would store for the day, then persists nothing", async () => {
    await withRollback(async (tx) => {
      const a = key();
      await tx.insert(analyticsEvents).values([
        event({ visitorKey: a, occurredAt: at("09:00"), source: "instagram" }),
        event({ visitorKey: a, occurredAt: at("09:01"), path: "/products" }),
        event({ visitorKey: key(), occurredAt: at("09:05"), source: "google" }),
      ]);
      const read = await previewRollupDay(tx, DAY, async (inner) => (await load(inner as TestTx)).daily, NOW);
      expect(read).toMatchObject({ visitors: 2, sessions: 2, pageViews: 3 });
      const after = await load(tx);
      expect(after.daily).toBeUndefined();
      expect(after.pages).toEqual([]);
    });
  });

  test("a read error propagates and still rolls back; a bad day is refused", async () => {
    await withRollback(async (tx) => {
      await expect(previewRollupDay(tx, DAY, async () => Promise.reject(new Error("boom")), NOW)).rejects.toThrow("boom");
      expect((await load(tx)).daily).toBeUndefined();
      await expect(previewRollupDay(tx, "2026-12-24", async () => 1, NOW)).rejects.toBeInstanceOf(RollupDayError);
    });
  });
});

describe("runAnalyticsRollup", () => {
  test("covers today-3 to yesterday and deletes the salts of finished days only", async () => {
    await withRollback(async (tx) => {
      await tx.insert(analyticsSalts).values([
        { day: "2026-12-21", salt: randomBytes(32) },
        { day: "2026-12-22", salt: randomBytes(32) },
        { day: "2026-12-23", salt: randomBytes(32) }, // today: kept
      ]);
      const summary = await runAnalyticsRollup(tx, NOW);
      expect(summary.days).toEqual(["2026-12-20", "2026-12-21", "2026-12-22"]);
      expect(summary.failed).toEqual([]);
      expect(summary.saltsDeleted).toBe(2);
      expect((await tx.select({ day: analyticsSalts.day }).from(analyticsSalts)).map((row) => row.day)).toEqual(["2026-12-23"]);
    });
  });
});

test("the rollup has its own lock-sharing cron job name, and counts only paid-like statuses", () => {
  expect(CRON_JOBS).toContain("analyticsRollup");
  expect(ANALYTICS_PAID_ORDER_STATUSES).toEqual(["paid", "refunded", "partially_refunded", "chargeback"]);
});
