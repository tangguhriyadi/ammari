import { describe, expect, test } from "vitest";
import { readGeo } from "./geo";
import { TokenBucketLimiter } from "./rate-limit";
import { visitorKey } from "./visitor-key";

// docs/plans/visitor-analytics.md §2, §3.2 step 7, §3.3 (geo).

const SALT_A = Buffer.alloc(32, 1);
const SALT_B = Buffer.alloc(32, 2);
const UA = "Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0 Mobile Safari/537.36";

describe("visitorKey", () => {
  test("16 bytes, stable for the same salt, address and agent", () => {
    const key = visitorKey(SALT_A, "203.0.113.7", UA);
    expect(key).toHaveLength(16);
    expect(visitorKey(SALT_A, "203.0.113.7", UA).equals(key)).toBe(true);
  });

  test("a different day's salt, address or agent gives a different key", () => {
    const key = visitorKey(SALT_A, "203.0.113.7", UA);
    expect(visitorKey(SALT_B, "203.0.113.7", UA).equals(key)).toBe(false);
    expect(visitorKey(SALT_A, "203.0.113.8", UA).equals(key)).toBe(false);
    expect(visitorKey(SALT_A, "203.0.113.7", `${UA} x`).equals(key)).toBe(false);
  });

  test("the separator keeps address and agent apart", () => {
    expect(visitorKey(SALT_A, "1.2.3.4", "5 x").equals(visitorKey(SALT_A, "1.2.3.45", " x"))).toBe(false);
  });

  test("refuses a salt of the wrong length", () => {
    expect(() => visitorKey(Buffer.alloc(16), "203.0.113.7", UA)).toThrow(/32 bytes/);
  });
});

describe("TokenBucketLimiter", () => {
  test("allows a burst, then refills at the steady rate", () => {
    let now = 0;
    const limiter = new TokenBucketLimiter({ capacity: 3, refillPerSecond: 1, maxKeys: 100, now: () => now });
    expect([limiter.take("a"), limiter.take("a"), limiter.take("a"), limiter.take("a")]).toEqual([true, true, true, false]);
    expect(limiter.take("b")).toBe(true);
    now = 1_000;
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(false);
    now = 60_000;
    expect([limiter.take("a"), limiter.take("a"), limiter.take("a"), limiter.take("a")]).toEqual([true, true, true, false]);
  });

  test("never holds more than maxKeys entries", () => {
    let now = 0;
    const limiter = new TokenBucketLimiter({ capacity: 2, refillPerSecond: 1, maxKeys: 10, now: () => now });
    for (let i = 0; i < 50; i += 1) {
      now += 10;
      limiter.take(`k${i}`);
    }
    expect(limiter.size).toBeLessThanOrEqual(10);
  });
});

describe("readGeo", () => {
  const headers = (values: Record<string, string>) => new Headers(values);

  test("country, region and city from the Cloudflare visitor location headers", () => {
    expect(readGeo(headers({ "cf-ipcountry": "ID", "cf-region": "West Java", "cf-ipcity": "Bandung" }))).toEqual({ country: "ID", region: "West Java", city: "Bandung" });
    expect(readGeo(headers({ "cf-ipcountry": "id" }))).toEqual({ country: "ID", region: null, city: null });
  });

  test("missing, empty, unknown (XX) and Tor (T1) are null, never ''", () => {
    expect(readGeo(headers({}))).toEqual({ country: null, region: null, city: null });
    expect(readGeo(headers({ "cf-ipcountry": "XX", "cf-region": "  ", "cf-ipcity": "" }))).toEqual({ country: null, region: null, city: null });
    expect(readGeo(headers({ "cf-ipcountry": "T1" })).country).toBeNull();
    expect(readGeo(headers({ "cf-ipcountry": "IDN" })).country).toBeNull();
  });

  test("capped at 80 characters, control characters removed", () => {
    const geo = readGeo(headers({ "cf-ipcity": "a".repeat(120), "cf-region": "Jawa\tBarat" }));
    expect(geo.city).toHaveLength(80);
    expect(geo.region).toBe("JawaBarat");
  });

  test("a UTF-8 city name sent as raw header bytes is decoded", () => {
    const raw = Buffer.from("São Paulo", "utf8").toString("latin1");
    expect(readGeo(headers({ "cf-ipcity": raw })).city).toBe("São Paulo");
  });
});
