import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { analyticsDaily, analyticsSalts } from "@ammari/db/schema";
import { inArray } from "drizzle-orm";

// docs/plans/visitor-analytics.md §5.3: the rollup cron route shares the cron auth and run lock.

let currentDb: TestTx | null = null;
vi.mock("@/lib/db", () => ({
  get defaultDb() {
    if (!currentDb) throw new Error("no test transaction");
    return currentDb;
  },
}));

const route = await import("./route");
const SECRET = randomBytes(24).toString("hex");

beforeEach(() => {
  process.env.INTERNAL_CRON_SECRET = SECRET;
});
afterEach(() => {
  delete process.env.INTERNAL_CRON_SECRET;
  currentDb = null;
  vi.restoreAllMocks();
});

const call = (headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }) => route.POST(new Request("http://web:3000/api/internal/analytics/rollup", { method: "POST", headers }));

describe("POST /api/internal/analytics/rollup", () => {
  test("refuses a call without the secret, through a proxy, or when unconfigured", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await call({})).status).toBe(401);
    expect((await call({ authorization: `Bearer ${SECRET}`, "cf-ray": "x" })).status).toBe(404);
    delete process.env.INTERNAL_CRON_SECRET;
    expect((await call()).status).toBe(503);
  });

  test("rebuilds the last days and deletes finished days' salts", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    await withRollback(async (tx) => {
      currentDb = tx;
      await tx.insert(analyticsSalts).values({ day: "2020-01-01", salt: randomBytes(32) });
      const response = await call();
      const body = (await response.json()) as { days: string[]; failed: unknown[]; saltsDeleted: number };
      expect(response.status).toBe(200);
      expect(body.days).toHaveLength(3);
      expect(body.failed).toEqual([]);
      expect(body.saltsDeleted).toBeGreaterThanOrEqual(1);
      expect(await tx.select().from(analyticsDaily).where(inArray(analyticsDaily.day, body.days))).toHaveLength(3);
    });
  });
});
