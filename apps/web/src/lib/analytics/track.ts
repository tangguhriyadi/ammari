import type { BeaconEventCode } from "./payload";

// Client side of the visitor analytics (docs/plans/visitor-analytics.md §3.1). No cookie, no ID in
// any browser storage; the only thing ever stored is the staff opt-out boolean. Browser-only: every
// function guards for a missing `window`, so importing this on the server is harmless. Keep it
// small: components/analytics/beacon.test.ts enforces a gzip budget on the whole beacon.

export const ANALYTICS_URL = "/api/a";
export const OPTOUT_KEY = "ammari_analytics_optout";
export const OPTOUT_PARAM = "ammari_optout";
// Mirrors ANALYTICS_PATH_MAX from the db schema, which would drag the whole schema into the browser bundle.
const PATH_MAX = 200;
const UTM_NAMES = ["utm_source", "utm_medium", "utm_campaign"] as const;

interface Payload {
  e: BeaconEventCode;
  p: string;
  r?: string;
  q?: Record<string, string>;
  i?: string;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** `?ammari_optout=1` sets the staff opt-out flag, `=0` clears it, and the parameter is removed from
 * the address bar either way. Runs before the first hit. */
export function applyOptOutParam(): void {
  const params = new URLSearchParams(window.location.search);
  const value = params.get(OPTOUT_PARAM);
  if (value === null) return;
  const store = storage();
  try {
    if (value === "1") store?.setItem(OPTOUT_KEY, "1");
    else if (value === "0") store?.removeItem(OPTOUT_KEY);
  } catch {
    // Storage full or blocked: the device simply stays counted.
  }
  params.delete(OPTOUT_PARAM);
  const search = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
}

/** Nothing is sent: GPC/DNT, an automated browser, a staff device, or a page that is not public. */
export function isBlocked(pathname: string = window.location.pathname): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (nav.globalPrivacyControl === true || nav.doNotTrack === "1" || nav.webdriver) return true;
  if (/^\/(?:api|preview|_next)(?:\/|$)/.test(pathname) || pathname.length > PATH_MAX) return true;
  try {
    return storage()?.getItem(OPTOUT_KEY) === "1";
  } catch {
    return false;
  }
}

function utmSubset(): Record<string, string> | undefined {
  const params = new URLSearchParams(window.location.search);
  const q: Record<string, string> = {};
  for (const name of UTM_NAMES) {
    const value = params.get(name);
    if (value) q[name] = value.slice(0, 100);
  }
  return Object.keys(q).length > 0 ? q : undefined;
}

/** The referrer, only when it is another site: an own-site referrer is internal navigation. */
function externalReferrer(): string | undefined {
  const referrer = document.referrer;
  if (!referrer) return undefined;
  try {
    const bare = (host: string) => host.replace(/^www\./, "");
    const url = new URL(referrer);
    // Only the origin leaves the browser: the server keeps just the host anyway.
    return bare(url.hostname) === bare(window.location.hostname) ? undefined : url.origin;
  } catch {
    return undefined;
  }
}

// Whether the server has said the collector is off (`x-analytics: off`, see ingest.ts). Kept for the page
// session only (module memory), so flipping ANALYTICS_ENABLED needs no rebuild and no dynamic layout.
let serverOff = false;
// The first send of a page load goes by fetch, because sendBeacon cannot read the response; once the
// server has answered "on", the rest use sendBeacon.
let probed = false;

function sendViaFetch(body: string): void {
  fetch(ANALYTICS_URL, { method: "POST", body, keepalive: true, credentials: "omit" })
    .then((response) => {
      if (response.headers.get("x-analytics") === "off") serverOff = true;
      else probed = true;
    })
    .catch(() => {});
}

function send(payload: Payload): void {
  if (serverOff) return;
  const body = JSON.stringify(payload);
  if (!probed) return sendViaFetch(body);
  try {
    if (navigator.sendBeacon?.(ANALYTICS_URL, new Blob([body], { type: "text/plain" }))) return;
  } catch {
    // Fall through to fetch.
  }
  sendViaFetch(body);
}

let firstHit = true;
let pageViewDone: Promise<void> = Promise.resolve();

function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 1);
  return () => clearTimeout(id);
}

/** A page view of the current location, after paint. Returns what cancels it (route change, unmount). */
export function trackPageView(): () => void {
  let done!: () => void;
  pageViewDone = new Promise<void>((resolve) => (done = resolve));
  const cancel = whenIdle(() => {
    try {
      if (!isBlocked()) {
        const payload: Payload = { e: "pv", p: window.location.pathname };
        if (firstHit) {
          const r = externalReferrer();
          if (r) payload.r = r;
        }
        const q = utmSubset();
        if (q) payload.q = q;
        firstHit = false;
        send(payload);
      }
    } finally {
      done();
    }
  });
  return () => {
    cancel();
    done();
  };
}

// The same mount event for the same page twice in a row (React's dev double-mount) counts once.
let lastKey = "";
let lastAt = 0;

async function afterPageView(): Promise<void> {
  let waited: Promise<void>;
  do {
    waited = pageViewDone;
    await waited;
  } while (waited !== pageViewDone);
}

/** `view_item` (vi), `add_to_cart` (atc) or `begin_checkout` (bc). Sent after the page view of the
 * same render (the server may still store two beacons out of order; the rollup does not depend on it). */
export function track(event: Exclude<BeaconEventCode, "pv">, productId?: string): void {
  if (typeof window === "undefined") return;
  // The page the event belongs to is fixed now: if the visitor has moved on by the time the page view
  // settles, the event is dropped rather than recorded on the next page.
  const path = window.location.pathname;
  // A macrotask later, so the layout's Beacon (a parent: its effect runs after this one) has started.
  setTimeout(() => {
    void afterPageView().then(() => {
      if (window.location.pathname !== path || isBlocked(path)) return;
      const key = `${event}|${path}|${productId ?? ""}`;
      const now = Date.now();
      // Only the mount events: two real add-to-cart taps must both count.
      if (event !== "atc") {
        if (key === lastKey && now - lastAt < 1000) return;
        lastKey = key;
        lastAt = now;
      }
      send(productId ? { e: event, p: path, i: productId } : { e: event, p: path });
    }).catch(() => {});
  }, 0);
}
