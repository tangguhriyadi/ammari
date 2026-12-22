import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { testDb, withRollback, type TestTx } from "@ammari/db/test-utils";
import { analyticsEvents, analyticsSalts } from "@ammari/db/schema";
import { createGeoWatch, GEO_WARN_AFTER, handleBeacon, type IngestDeps } from "./ingest";
import { LogThrottle } from "./log-throttle";
import { TokenBucketLimiter } from "./rate-limit";
import { createSaltStore, SALT_FAILURE_COOLDOWN_MS } from "./salt";

// docs/plans/visitor-analytics.md §3.2, §9 (route tests, S2): every refusal writes nothing; a valid
// event answers 204 before its insert runs, and the stored row holds no IP and no User-Agent.

const ORIGIN = "https://ammari.example";
const IP = "203.0.113.77";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 351.0.0.20.98";
const NOW = new Date("2026-12-22T03:00:00Z"); // 10:00 WIB, Jakarta day 2026-12-22
const BASE_ENV = { ANALYTICS_ENABLED: "true", DEPLOY_ENV: "production", BETTER_AUTH_URL: ORIGIN };

interface Harness {
  deps: IngestDeps;
  tasks: (() => Promise<void>)[];
  flush: () => Promise<void>;
}

function harness(db: TestTx, overrides: Partial<IngestDeps> = {}): Harness {
  const tasks: (() => Promise<void>)[] = [];
  const deps: IngestDeps = {
    db,
    env: BASE_ENV,
    now: () => NOW,
    schedule: (task) => tasks.push(task),
    globalLimiter: new TokenBucketLimiter({ capacity: 10_000, refillPerSecond: 100, maxKeys: 1 }),
    ipLimiter: new TokenBucketLimiter({ capacity: 1000, refillPerSecond: 10, maxKeys: 1000 }),
    limiter: new TokenBucketLimiter({ capacity: 20, refillPerSecond: 1, maxKeys: 1000 }),
    inflight: { count: 0, max: 100 },
    salts: createSaltStore(),
    geoWatch: createGeoWatch(),
    logs: new LogThrottle(),
    ...overrides,
  };
  return {
    deps,
    tasks,
    flush: async () => {
      for (const task of tasks.splice(0)) await task();
    },
  };
}

function beacon(body: unknown, headers: Record<string, string> = {}): Request {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(`${ORIGIN}/api/a`, {
    method: "POST",
    body: text,
    headers: { "content-type": "text/plain;charset=UTF-8", origin: ORIGIN, "user-agent": UA, "cf-connecting-ip": IP, "cf-ipcountry": "ID", "cf-region": "West Java", "cf-ipcity": "Bandung", ...headers },
  });
}

const PAGE_VIEW = { e: "pv", p: "/products/gamis-a", r: "https://l.instagram.com/", q: { utm_campaign: "ramadan" } };

async function rows(tx: TestTx) {
  return tx.select().from(analyticsEvents).where(eq(analyticsEvents.day, "2026-12-22"));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("handleBeacon: a valid event", () => {
  test("answers 204 before the insert, then stores only derived fields", async () => {
    await withRollback(async (tx) => {
      const h = harness(tx);
      const response = await handleBeacon(beacon(PAGE_VIEW), h.deps);
      expect(response.status).toBe(204);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(h.tasks).toHaveLength(1);
      expect(await rows(tx)).toHaveLength(0);

      await h.flush();
      const [row, ...rest] = await rows(tx);
      expect(rest).toHaveLength(0);
      expect(row).toMatchObject({
        day: "2026-12-22",
        eventType: "page_view",
        path: "/products/gamis-a",
        productId: null,
        referrerHost: "l.instagram.com",
        utmSource: null,
        utmCampaign: "ramadan",
        source: "instagram",
        device: "mobile",
        browser: "instagram",
        country: "ID",
        region: "West Java",
        city: "Bandung",
      });
      expect(row!.occurredAt.toISOString()).toBe(NOW.toISOString());
      expect(row!.visitorKey).toHaveLength(16);
      const stored = JSON.stringify(row);
      expect(stored).not.toContain(IP);
      expect(stored).not.toContain("iPhone");
    });
  });

  test("same visitor, same day: one key; a new day: a new key, and the old salt is gone", async () => {
    await withRollback(async (tx) => {
      let now = NOW;
      const h = harness(tx, { now: () => now });
      await handleBeacon(beacon(PAGE_VIEW), h.deps);
      await handleBeacon(beacon({ e: "bc", p: "/checkout" }), h.deps);
      now = new Date("2026-12-22T17:30:00Z"); // 00:30 WIB on 2026-12-23
      await handleBeacon(beacon(PAGE_VIEW), h.deps);
      await h.flush();
      const all = await tx.select().from(analyticsEvents).where(inArray(analyticsEvents.day, ["2026-12-22", "2026-12-23"]));
      const [first, second, third] = all.sort((a, b) => a.id - b.id);
      expect(first!.visitorKey.equals(second!.visitorKey)).toBe(true);
      expect(third!.day).toBe("2026-12-23");
      expect(third!.visitorKey.equals(first!.visitorKey)).toBe(false);
      const salts = await tx.select({ day: analyticsSalts.day }).from(analyticsSalts);
      expect(salts.map((salt) => salt.day)).toEqual(["2026-12-23"]);
    });
  });

  test("a different address or agent is a different visitor; an IPv6 /64 is one visitor", async () => {
    await withRollback(async (tx) => {
      const h = harness(tx);
      await handleBeacon(beacon(PAGE_VIEW, { "cf-connecting-ip": "2001:db8:1:2::aaaa" }), h.deps);
      await handleBeacon(beacon(PAGE_VIEW, { "cf-connecting-ip": "2001:db8:1:2::bbbb" }), h.deps);
      await handleBeacon(beacon(PAGE_VIEW, { "cf-connecting-ip": "203.0.113.78" }), h.deps);
      await h.flush();
      const [a, b, c] = (await rows(tx)).sort((x, y) => x.id - y.id);
      expect(a!.visitorKey.equals(b!.visitorKey)).toBe(true);
      expect(c!.visitorKey.equals(a!.visitorKey)).toBe(false);
    });
  });

  test("product events, a referrer on our own site, and missing Cloudflare location headers", async () => {
    await withRollback(async (tx) => {
      const h = harness(tx);
      const productId = "0b3c7e0e-8d0f-4e5e-9a31-6c2a8f1d2b44";
      const noGeo = { "cf-ipcountry": "", "cf-region": "", "cf-ipcity": "" };
      expect((await handleBeacon(beacon({ e: "vi", p: "/products/gamis-a", i: productId, r: `${ORIGIN}/links` }, noGeo), h.deps)).status).toBe(204);
      expect((await handleBeacon(beacon({ e: "atc", p: "/products/gamis-a", i: productId }, noGeo), h.deps)).status).toBe(204);
      await h.flush();
      const stored = (await rows(tx)).sort((x, y) => x.id - y.id);
      expect(stored.map((row) => [row.eventType, row.productId, row.referrerHost, row.source, row.country, row.region, row.city])).toEqual([
        ["view_item", productId, null, "instagram", null, null, null],
        ["add_to_cart", productId, null, "instagram", null, null, null],
      ]);
    });
  });

  test("an insert failure is logged by name and code only, never thrown", async () => {
    await withRollback(async (tx) => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failingDb = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop === "insert") return () => ({ values: () => Promise.reject(Object.assign(new Error("boom 203.0.113.77"), { code: "23514" })) });
          return Reflect.get(target, prop, receiver);
        },
      });
      const h = harness(failingDb as TestTx);
      expect((await handleBeacon(beacon(PAGE_VIEW), h.deps)).status).toBe(204);
      await h.flush();
      expect(errors).toHaveBeenCalledWith("[analytics] event insert failed", { error: "Error", code: "23514" });
      expect(JSON.stringify(errors.mock.calls)).not.toContain(IP);
      expect(h.deps.inflight.count).toBe(0);
      // A dead database logs at most hourly per error code, not once per beacon.
      for (let i = 0; i < 5; i += 1) await handleBeacon(beacon(PAGE_VIEW), h.deps);
      await h.flush();
      expect(errors).toHaveBeenCalledTimes(1);
    });
  });
});

describe("handleBeacon: refusals write nothing", () => {
  async function refused(request: Request, status: number, overrides: Partial<IngestDeps> = {}) {
    await withRollback(async (tx) => {
      const h = harness(tx, overrides);
      expect((await handleBeacon(request, h.deps)).status).toBe(status);
      expect(h.tasks).toHaveLength(0);
      await h.flush();
      expect(await rows(tx)).toHaveLength(0);
    });
  }

  test("off: ANALYTICS_ENABLED not 'true' (silently), or a DEPLOY_ENV typo (logged, throttled)", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await refused(beacon(PAGE_VIEW), 204, { env: { ...BASE_ENV, ANALYTICS_ENABLED: undefined } });
    await refused(beacon(PAGE_VIEW), 204, { env: { ...BASE_ENV, ANALYTICS_ENABLED: "1" } });
    expect(errors).not.toHaveBeenCalled();
    // Only the off switch tells the beacon to stop; an ordinary refusal does not.
    await withRollback(async (tx) => {
      const h = harness(tx, { env: { ...BASE_ENV, ANALYTICS_ENABLED: undefined } });
      expect((await handleBeacon(beacon(PAGE_VIEW), h.deps)).headers.get("x-analytics")).toBe("off");
      expect((await handleBeacon(beacon(PAGE_VIEW, { "sec-gpc": "1" }), harness(tx).deps)).headers.get("x-analytics")).toBeNull();
    });
    const logs = new LogThrottle();
    await refused(beacon(PAGE_VIEW), 204, { env: { ...BASE_ENV, DEPLOY_ENV: "prod" }, logs });
    await refused(beacon(PAGE_VIEW), 204, { env: { ...BASE_ENV, DEPLOY_ENV: "prod" }, logs });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toContain("ANALYTICS_ENABLED is true but DEPLOY_ENV must be");
  });

  test("a malformed BETTER_AUTH_URL drops events with a logged reason, never a 500", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await refused(beacon(PAGE_VIEW), 204, { env: { ...BASE_ENV, BETTER_AUTH_URL: "not a url" } });
    expect(String(errors.mock.calls[0]![0])).toContain("BETTER_AUTH_URL is not a valid URL");
  });

  test("Global Privacy Control, Do Not Track and prefetches", async () => {
    await refused(beacon(PAGE_VIEW, { "sec-gpc": "1" }), 204);
    await refused(beacon(PAGE_VIEW, { dnt: "1" }), 204);
    await refused(beacon(PAGE_VIEW, { "sec-purpose": "prefetch;prerender" }), 204);
    await refused(beacon(PAGE_VIEW, { purpose: "prefetch" }), 204);
    await refused(beacon(PAGE_VIEW, { "next-router-prefetch": "1" }), 204);
  });

  test("a foreign, opaque or missing origin; a same-origin Referer is enough without Origin", async () => {
    await refused(beacon(PAGE_VIEW, { origin: "https://evil.example" }), 204);
    await refused(beacon(PAGE_VIEW, { origin: "null" }), 204);
    await refused(beacon(PAGE_VIEW, { origin: "http://ammari.example" }), 204);
    const noOrigin = beacon(PAGE_VIEW);
    noOrigin.headers.delete("origin");
    await refused(noOrigin, 204);
    await withRollback(async (tx) => {
      const h = harness(tx);
      const request = beacon(PAGE_VIEW, { referer: `${ORIGIN}/products/gamis-a` });
      request.headers.delete("origin");
      expect((await handleBeacon(request, h.deps)).status).toBe(204);
      expect(h.tasks).toHaveLength(1);
    });
  });

  test("www is the same site", async () => {
    await withRollback(async (tx) => {
      const h = harness(tx);
      expect((await handleBeacon(beacon(PAGE_VIEW, { origin: "https://www.ammari.example" }), h.deps)).status).toBe(204);
      expect(h.tasks).toHaveLength(1);
    });
  });

  test("bots by User-Agent and by Cloudflare's verified-bot header", async () => {
    await refused(beacon(PAGE_VIEW, { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" }), 204);
    await refused(beacon(PAGE_VIEW, { "user-agent": "" }), 204);
    await refused(beacon(PAGE_VIEW, { "x-ammari-verified-bot": "true" }), 204);
  });

  test("no client address in production is dropped (logged, throttled); locally it counts as loopback", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const noIp = () => {
      const request = beacon(PAGE_VIEW);
      request.headers.delete("cf-connecting-ip");
      return request;
    };
    const logs = new LogThrottle();
    await refused(noIp(), 204, { logs });
    await refused(beacon(PAGE_VIEW, { "cf-connecting-ip": "not-an-ip" }), 204, { logs });
    expect(errors.mock.calls.filter(([message]) => String(message).includes("CF-Connecting-IP"))).toHaveLength(1);
    await withRollback(async (tx) => {
      const h = harness(tx, { env: { ...BASE_ENV, DEPLOY_ENV: "development" } });
      expect((await handleBeacon(noIp(), h.deps)).status).toBe(204);
      expect(h.tasks).toHaveLength(1);
    });
  });

  test("oversized: by Content-Length (413) and by the actual body", async () => {
    await refused(beacon(PAGE_VIEW, { "content-length": "2048" }), 413);
    await refused(beacon(PAGE_VIEW, { "content-length": "abc" }), 413);
    await refused(beacon({ ...PAGE_VIEW, r: `https://www.google.com/${"a".repeat(1100)}` }), 413);
  });

  test("invalid bodies: 400", async () => {
    await refused(beacon({ ...PAGE_VIEW, extra: "x" }), 400);
    await refused(beacon({ e: "pv", p: "/", q: { voucher: "SECRET" } }), 400);
    await refused(beacon({ e: "pv", p: "/api/a" }), 400);
    await refused(beacon("not json"), 400);
    await refused(beacon(""), 400);
  });

  test("a body stream that fails (client gone) is a 400, not a 500", async () => {
    const broken = new Request(`${ORIGIN}/api/a`, {
      method: "POST",
      body: new ReadableStream({ pull: (controller) => controller.error(new Error("aborted")) }),
      // @ts-expect-error Node's fetch needs duplex for a stream body.
      duplex: "half",
      headers: { origin: ORIGIN, "user-agent": UA, "cf-connecting-ip": IP },
    });
    await refused(broken, 400);
  });

  test("the salt cannot be loaded: 503, logged without values", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await refused(beacon(PAGE_VIEW), 503, { salts: { get: () => Promise.reject(Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" })) } });
    expect(errors).toHaveBeenCalledWith("[analytics] salt unavailable; events are dropped", { error: "Error", code: "ECONNREFUSED" });
  });

  test("over the per-visitor limit: 429 after the burst", async () => {
    await withRollback(async (tx) => {
      const h = harness(tx, { limiter: new TokenBucketLimiter({ capacity: 3, refillPerSecond: 1, maxKeys: 100, now: () => 0 }) });
      const statuses = [];
      for (let i = 0; i < 4; i += 1) statuses.push((await handleBeacon(beacon(PAGE_VIEW), h.deps)).status);
      expect(statuses).toEqual([204, 204, 204, 429]);
      expect(h.tasks).toHaveLength(3);
      // Another visitor is not affected.
      expect((await handleBeacon(beacon(PAGE_VIEW, { "cf-connecting-ip": "198.51.100.1" }), h.deps)).status).toBe(204);
    });
  });
});

describe("handleBeacon: flood limits", () => {
  test("the process-wide limit caps a flood from many addresses", async () => {
    await withRollback(async (tx) => {
      const h = harness(tx, { globalLimiter: new TokenBucketLimiter({ capacity: 3, refillPerSecond: 1, maxKeys: 1, now: () => 0 }) });
      const statuses = [];
      for (let i = 0; i < 5; i += 1) statuses.push((await handleBeacon(beacon(PAGE_VIEW, { "cf-connecting-ip": `198.51.100.${i + 1}` }), h.deps)).status);
      expect(statuses).toEqual([204, 204, 204, 429, 429]);
    });
  });

  test("past the in-flight cap new events are dropped (503, logged) until inserts finish", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await withRollback(async (tx) => {
      const h = harness(tx, { inflight: { count: 0, max: 2 } });
      const statuses = [];
      for (let i = 0; i < 3; i += 1) statuses.push((await handleBeacon(beacon(PAGE_VIEW), h.deps)).status);
      expect(statuses).toEqual([204, 204, 503]);
      expect(warn).toHaveBeenCalledTimes(1);
      await h.flush();
      expect(h.deps.inflight.count).toBe(0);
      expect((await handleBeacon(beacon(PAGE_VIEW), h.deps)).status).toBe(204);
    });
  });
});

describe("handleBeacon: per-address limit", () => {
  test("rotating User-Agents from one address cannot bypass the limit", async () => {
    await withRollback(async (tx) => {
      const h = harness(tx, { ipLimiter: new TokenBucketLimiter({ capacity: 5, refillPerSecond: 1, maxKeys: 100, now: () => 0 }) });
      const statuses = [];
      for (let i = 0; i < 7; i += 1) statuses.push((await handleBeacon(beacon(PAGE_VIEW, { "user-agent": `${UA} build/${i}` }), h.deps)).status);
      expect(statuses).toEqual([204, 204, 204, 204, 204, 429, 429]);
      expect(h.tasks).toHaveLength(5);
    });
  });
});

describe("handleBeacon: Cloudflare location headers missing in production", () => {
  test(`warns after ${GEO_WARN_AFTER} events in a row without cf-ipcountry; an event with it restarts the count`, async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await withRollback(async (tx) => {
      // Inserts are never flushed here, so the in-flight cap is raised out of the way.
      const many = { limiter: new TokenBucketLimiter({ capacity: 1000, refillPerSecond: 1, maxKeys: 100 }), inflight: { count: 0, max: 10_000 } };
      const h = harness(tx, many);
      for (let i = 0; i < GEO_WARN_AFTER - 1; i += 1) await handleBeacon(beacon(PAGE_VIEW, { "cf-ipcountry": "" }), h.deps);
      await handleBeacon(beacon(PAGE_VIEW), h.deps);
      for (let i = 0; i < GEO_WARN_AFTER - 1; i += 1) await handleBeacon(beacon(PAGE_VIEW, { "cf-ipcountry": "" }), h.deps);
      expect(warn).not.toHaveBeenCalled();
      await handleBeacon(beacon(PAGE_VIEW, { "cf-ipcountry": "" }), h.deps);
      expect(warn).toHaveBeenCalledTimes(1);
      // The headers vanish again later: it warns again (hourly at most, a fresh throttle here).
      const later = harness(tx, { ...many, inflight: { count: 0, max: 10_000 }, geoWatch: h.deps.geoWatch });
      for (let i = 0; i < GEO_WARN_AFTER; i += 1) await handleBeacon(beacon(PAGE_VIEW, { "cf-ipcountry": "" }), later.deps);
      expect(warn).toHaveBeenCalledTimes(2);
    });
  });
});

describe("createSaltStore", () => {
  test("concurrent first requests in two processes agree on one salt (committed, not rolled back)", async () => {
    const day = `2099-${String(1 + (randomBytes(1)[0]! % 12)).padStart(2, "0")}-15`;
    try {
      const [a, b] = await Promise.all([createSaltStore().get(testDb, day), createSaltStore().get(testDb, day)]);
      expect(a).toHaveLength(32);
      expect(a.equals(b)).toBe(true);
      expect(await testDb.select().from(analyticsSalts).where(eq(analyticsSalts.day, day))).toHaveLength(1);
    } finally {
      await testDb.delete(analyticsSalts).where(eq(analyticsSalts.day, day));
    }
  });

  test("cached for the day: one load per process per day; a failed load is retried after a cooldown", async () => {
    await withRollback(async (tx) => {
      const random = vi.fn(() => randomBytes(32));
      const store = createSaltStore({ random });
      const [a, b] = await Promise.all([store.get(tx, "2026-12-22"), store.get(tx, "2026-12-22")]);
      expect(a.equals(b)).toBe(true);
      expect((await store.get(tx, "2026-12-22")).equals(a)).toBe(true);
      expect(random).toHaveBeenCalledTimes(1);
    });
    let calls = 0;
    const flaky = {
      execute: () => {
        calls += 1;
        return Promise.reject(new Error("down"));
      },
    } as unknown as TestTx;
    let now = 0;
    const store = createSaltStore({ now: () => now });
    await expect(store.get(flaky, "2026-12-22")).rejects.toThrow("down");
    await expect(store.get(flaky, "2026-12-22")).rejects.toThrow("down");
    expect(calls).toBe(1);
    now = SALT_FAILURE_COOLDOWN_MS;
    await expect(store.get(flaky, "2026-12-22")).rejects.toThrow("down");
    expect(calls).toBe(2);
  });

  test("an older day than the newest salted one is refused, never re-created", async () => {
    await withRollback(async (tx) => {
      const store = createSaltStore();
      await store.get(tx, "2026-12-23");
      await expect(store.get(tx, "2026-12-22")).rejects.toThrow(/older than the newest salted day/);
      expect((await tx.select({ day: analyticsSalts.day }).from(analyticsSalts)).map((row) => row.day)).toEqual(["2026-12-23"]);
      // The handler drops such an event quietly.
      const h = harness(tx, { salts: store, now: () => NOW });
      expect((await handleBeacon(beacon(PAGE_VIEW), h.deps)).status).toBe(503);
      expect(h.tasks).toHaveLength(0);
    });
  });
});
