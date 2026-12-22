import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { checkoutOrderValues, insertOrder } from "@ammari/db/test-fixtures";
import { analyticsOrderAttribution } from "@ammari/db/schema";
import { recordOrderAttribution, type AttributionDeps } from "./attribution";
import { LogThrottle } from "./log-throttle";
import { createSaltStore } from "./salt";
import { visitorKey } from "./visitor-key";

// docs/plans/visitor-analytics.md §4: the visitor key of the placing request is stored with the order,
// computed on the server from the same inputs as the beacon; nothing from the client is trusted, and a
// failure never reaches the order.

const NOW = new Date("2026-12-22T03:00:00Z");
const IP = "203.0.113.77";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const ENV = { ANALYTICS_ENABLED: "true", DEPLOY_ENV: "production" };

const headers = (extra: Record<string, string> = {}) => new Headers({ "user-agent": UA, "cf-connecting-ip": IP, ...extra });

function deps(db: TestTx, overrides: Partial<AttributionDeps> = {}): AttributionDeps {
  return { db, env: ENV, salts: createSaltStore(), logs: new LogThrottle(), ...overrides };
}

async function placedOrder(tx: TestTx) {
  return insertOrder(tx, { ...checkoutOrderValues(), createdAt: new Date("2026-12-22T16:59:00Z"), orderDate: NOW });
}

const rowsFor = (tx: TestTx, orderId: string) => tx.select().from(analyticsOrderAttribution).where(eq(analyticsOrderAttribution.orderId, orderId));

describe("recordOrderAttribution", () => {
  test("stores the same visitor key the beacon derives, on the order's Jakarta placing day", async () => {
    await withRollback(async (tx) => {
      const order = await placedOrder(tx);
      const d = deps(tx);
      expect(await recordOrderAttribution(d, order.id, { headers: headers(), at: NOW })).toBe("recorded");
      const [row] = await rowsFor(tx, order.id);
      const salt = await d.salts.get(tx, "2026-12-22");
      expect(Buffer.from(row!.visitorKey).equals(visitorKey(salt, IP, UA))).toBe(true);
      // 16:59Z is 23:59 WIB: still Dec 22 in Jakarta.
      expect(row).toMatchObject({ orderId: order.id, day: "2026-12-22", placedAt: order.createdAt });
    });
  });

  test("a repeat call keeps the first row (ON CONFLICT DO NOTHING)", async () => {
    await withRollback(async (tx) => {
      const order = await placedOrder(tx);
      await recordOrderAttribution(deps(tx), order.id, { headers: headers(), at: NOW });
      await recordOrderAttribution(deps(tx), order.id, { headers: headers({ "user-agent": `${UA} other` }), at: NOW });
      expect(await rowsFor(tx, order.id)).toHaveLength(1);
    });
  });

  test.each([
    ["analytics off", {}, { env: { ...ENV, ANALYTICS_ENABLED: "false" } }, "off"],
    ["a bad DEPLOY_ENV", {}, { env: { ANALYTICS_ENABLED: "true", DEPLOY_ENV: "prodution" } }, "off"],
    ["GPC", { "sec-gpc": "1" }, {}, "opted_out"],
    ["DNT", { dnt: "1" }, {}, "opted_out"],
    ["a bot UA", { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" }, {}, "bot"],
    ["an empty UA", { "user-agent": "" }, {}, "bot"],
    ["no client address in production", { "cf-connecting-ip": "" }, {}, "no_address"],
  ] as const)("writes nothing for %s", async (_name, extra, override, expected) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await withRollback(async (tx) => {
      const order = await placedOrder(tx);
      const result = await recordOrderAttribution(deps(tx, override as Partial<AttributionDeps>), order.id, { headers: headers(extra), at: NOW });
      expect(result).toBe(expected);
      expect(await rowsFor(tx, order.id)).toEqual([]);
    });
    vi.restoreAllMocks();
  });

  test("outside production a missing address counts as 127.0.0.1", async () => {
    await withRollback(async (tx) => {
      const order = await placedOrder(tx);
      const d = deps(tx, { env: { ANALYTICS_ENABLED: "true", DEPLOY_ENV: "dev" } });
      expect(await recordOrderAttribution(d, order.id, { headers: headers({ "cf-connecting-ip": "" }), at: NOW })).toBe("recorded");
      const [row] = await rowsFor(tx, order.id);
      const salt = await d.salts.get(tx, "2026-12-22");
      expect(Buffer.from(row!.visitorKey).equals(visitorKey(salt, "127.0.0.1", UA))).toBe(true);
    });
  });

  test("a database failure is logged by code and returned, never thrown", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await withRollback(async (tx) => {
      const failing = deps(tx, { salts: { get: async () => randomBytes(32) } });
      const broken = { ...failing, db: { execute: async () => Promise.reject(Object.assign(new Error("secret row values"), { code: "57P01" })) } as unknown as TestTx };
      expect(await recordOrderAttribution(broken, "00000000-0000-4000-8000-000000000000", { headers: headers(), at: NOW })).toBe("failed");
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret row values");
    expect(error).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  test("keys under the placing day's salt even when the task runs after Jakarta midnight", async () => {
    await withRollback(async (tx) => {
      const order = await placedOrder(tx);
      const d = deps(tx);
      const placedAt = new Date("2026-12-22T16:59:58Z"); // 23:59:58 WIB
      expect(await recordOrderAttribution(d, order.id, { headers: headers(), at: placedAt })).toBe("recorded");
      const [row] = await rowsFor(tx, order.id);
      const salt = await d.salts.get(tx, "2026-12-22");
      expect(Buffer.from(row!.visitorKey).equals(visitorKey(salt, IP, UA))).toBe(true);
    });
  });

  test("a salt failure is logged and skipped", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await withRollback(async (tx) => {
      const d = deps(tx, { salts: { get: async () => Promise.reject(new Error("down")) } });
      expect(await recordOrderAttribution(d, "00000000-0000-4000-8000-000000000000", { headers: headers(), at: NOW })).toBe("salt_failed");
    });
    vi.restoreAllMocks();
  });
});
