// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Fresh module state (firstHit, active) per test.
async function load() {
  vi.resetModules();
  return import("./track");
}

// Every request, in order, as the server would see it (fetch, or sendBeacon's Blob).
const sent: { via: "fetch" | "beacon"; body: Promise<Record<string, unknown>> }[] = [];
let fetchHeaders: Record<string, string> = {};

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  fetchHeaders = {};
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => {
      sent.push({ via: "fetch", body: Promise.resolve(JSON.parse(String(init.body))) });
      return Promise.resolve(new Response(null, { status: 204, headers: fetchHeaders }));
    }),
  );
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: vi.fn((_url: string, blob: Blob) => {
      sent.push({ via: "beacon", body: blob.text().then((text) => JSON.parse(text)) });
      return true;
    }),
  });
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  Object.defineProperty(document, "referrer", { configurable: true, value: "" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ["globalPrivacyControl", "doNotTrack", "webdriver"]) Reflect.deleteProperty(navigator, key);
});

async function flush() {
  await vi.advanceTimersByTimeAsync(10);
  return Promise.all(sent.map(async (entry) => ({ via: entry.via, body: await entry.body })));
}

describe("page views", () => {
  test("a page view carries the path, the external referrer once, and only the three utm values", async () => {
    window.history.replaceState(null, "", "/products/haura?utm_source=IG&utm_campaign=Promo&voucher=SECRET&utm_term=x");
    Object.defineProperty(document, "referrer", { configurable: true, value: "https://l.instagram.com/?u=x" });
    const t = await load();
    t.trackPageView();
    t.trackPageView();
    const events = await flush();
    expect(events[0]).toEqual({ via: "fetch", body: { e: "pv", p: "/products/haura", r: "https://l.instagram.com", q: { utm_source: "IG", utm_campaign: "Promo" } } });
    // The referrer is for the first hit of a page load only.
    expect(events[1]?.body.r).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain("SECRET");
  });

  test("an own-site referrer (www or not) is never sent", async () => {
    Object.defineProperty(document, "referrer", { configurable: true, value: `https://www.${window.location.hostname}/links` });
    const t = await load();
    t.trackPageView();
    expect((await flush())[0]?.body).toEqual({ e: "pv", p: "/" });
  });

  test("cancelling before the idle callback sends nothing", async () => {
    const t = await load();
    t.trackPageView()();
    expect(await flush()).toEqual([]);
  });

  test("the first send reads the server's answer by fetch (keepalive, no credentials); later ones use sendBeacon", async () => {
    const t = await load();
    t.trackPageView();
    await flush();
    t.trackPageView();
    expect((await flush()).map((event) => event.via)).toEqual(["fetch", "beacon"]);
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/a", expect.objectContaining({ method: "POST", keepalive: true, credentials: "omit" }));
  });

  test("falls back to fetch when sendBeacon refuses", async () => {
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: vi.fn(() => false) });
    const t = await load();
    t.trackPageView();
    await flush();
    t.trackPageView();
    await flush();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  test("x-analytics: off stops every later send for the page session (no server flag in the layout)", async () => {
    fetchHeaders = { "x-analytics": "off" };
    const t = await load();
    t.trackPageView();
    await flush();
    expect(sent).toHaveLength(1);
    t.trackPageView();
    t.track("vi", "5b0c1d4e-1111-4222-8333-444455556666");
    await flush();
    expect(sent).toHaveLength(1);
  });
});

describe("nothing is sent", () => {
  test.each([
    ["GPC", () => Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: true })],
    ["DNT", () => Object.defineProperty(navigator, "doNotTrack", { configurable: true, value: "1" })],
    ["an automated browser", () => Object.defineProperty(navigator, "webdriver", { configurable: true, value: true })],
    ["the staff opt-out flag", () => window.localStorage.setItem("ammari_analytics_optout", "1")],
    ["a preview page", () => window.history.replaceState(null, "", "/preview/home")],
    ["an api path", () => window.history.replaceState(null, "", "/api/health")],
  ])("%s", async (_name, arrange) => {
    arrange();
    const t = await load();
    t.trackPageView();
    t.track("vi", "5b0c1d4e-1111-4222-8333-444455556666");
    expect(await flush()).toEqual([]);
  });
});

describe("opt-out parameter", () => {
  test("=1 sets the flag and strips only that parameter; =0 clears it", async () => {
    window.history.replaceState(null, "", "/?ammari_optout=1&utm_source=wa#x");
    const t = await load();
    t.applyOptOutParam();
    expect(window.localStorage.getItem("ammari_analytics_optout")).toBe("1");
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/?utm_source=wa#x");
    window.history.replaceState(null, "", "/?ammari_optout=0");
    t.applyOptOutParam();
    expect(window.localStorage.getItem("ammari_analytics_optout")).toBeNull();
    expect(window.location.search).toBe("");
  });

  test("another value changes nothing but is still removed", async () => {
    window.history.replaceState(null, "", "/?ammari_optout=yes");
    const t = await load();
    t.applyOptOutParam();
    expect(window.localStorage.getItem("ammari_analytics_optout")).toBeNull();
    expect(window.location.search).toBe("");
  });
});

describe("track()", () => {
  const PRODUCT = "5b0c1d4e-1111-4222-8333-444455556666";

  test("a funnel event follows the page view of the same render", async () => {
    window.history.replaceState(null, "", "/products/haura");
    const t = await load();
    // Child effect first (track), then the parent Beacon's (trackPageView).
    t.track("vi", PRODUCT);
    t.trackPageView();
    const events = await flush();
    expect(events.map((event) => event.body)).toEqual([
      { e: "pv", p: "/products/haura" },
      { e: "vi", p: "/products/haura", i: PRODUCT },
    ]);
  });

  test("begin_checkout has no product", async () => {
    window.history.replaceState(null, "", "/checkout");
    const t = await load();
    t.track("bc");
    expect((await flush())[0]?.body).toEqual({ e: "bc", p: "/checkout" });
  });

  test("a double mount (React dev) counts once, and still after the page view that survives", async () => {
    window.history.replaceState(null, "", "/products/haura");
    const t = await load();
    t.track("vi", PRODUCT);
    t.trackPageView()(); // strict mode: the first effect run is cleaned up ...
    t.track("vi", PRODUCT);
    t.trackPageView(); // ... and run again
    expect((await flush()).map((event) => event.body.e)).toEqual(["pv", "vi"]);
  });

  test("an event is dropped when the visitor left the page before it was sent", async () => {
    window.history.replaceState(null, "", "/products/haura");
    const t = await load();
    t.track("vi", PRODUCT);
    window.history.replaceState(null, "", "/cart");
    t.trackPageView();
    expect((await flush()).map((event) => event.body.e)).toEqual(["pv"]);
  });

  test("two quick add-to-cart events both count", async () => {
    window.history.replaceState(null, "", "/products/haura");
    const t = await load();
    t.track("atc", PRODUCT);
    t.track("atc", PRODUCT);
    expect((await flush()).map((event) => event.body.e)).toEqual(["atc", "atc"]);
  });
});
