import "server-only";
import { analyticsEvents } from "@ammari/db/schema";
import { readDeployEnv } from "@ammari/commerce/deploy-env";
import { errorLogFields } from "@ammari/commerce/errors";
import { jakartaDate } from "@ammari/commerce/jakarta-day";
import { rateLimitBucketForIp } from "@/lib/cart/ip-bucket";
import type { Database } from "@/lib/db";
import { isBotUserAgent } from "./bots";
import { readGeo, type Geo } from "./geo";
import type { LogThrottle } from "./log-throttle";
import { BEACON_MAX_BYTES, parseBeaconPayload, type BeaconEvent } from "./payload";
import type { TokenBucketLimiter } from "./rate-limit";
import { SaltDayWentBackError, type SaltStore } from "./salt";
import { classifySource } from "./source";
import { parseUserAgent } from "./user-agent";
import { visitorKey } from "./visitor-key";

// `POST /api/a`, the visitor-analytics ingest (docs/plans/visitor-analytics.md §3.2). Checks run
// cheapest first and every refusal writes nothing:
//   off → 204 · Content-Length over the cap → 413 · GPC/DNT/prefetch → 204 · foreign or missing
//   Origin → 204 · bot → 204 · no client address in production → 204 · body over the cap → 413 ·
//   invalid body → 400 · salt unavailable → 503 · over the global, per-address or per-visitor limit
//   → 429 · too many inserts already waiting → 503.
// A valid event answers 204 at once; the insert is handed to `schedule` (Next's `after()` in the
// route), so the client never waits on the database. No IP and no User-Agent leave this module: only
// the visitor key and the derived device/browser/source/geo are written. Conditions that would drop
// every event (misconfiguration, a dead database) are logged through `logs`, at most hourly per kind.

export interface IngestDeps {
  db: Database;
  env: Readonly<Record<string, string | undefined>>;
  now: () => Date;
  /** Runs `task` after the response is sent (`after()`); tests collect and await it. */
  schedule: (task: () => Promise<void>) => void;
  /** Whole process: the ceiling a botnet (many addresses) can push into the shared DB pool. */
  globalLimiter: TokenBucketLimiter;
  /** Per address bucket, so rotating User-Agents from one address cannot bypass `limiter`. */
  ipLimiter: TokenBucketLimiter;
  /** Per visitor key (address + User-Agent). */
  limiter: TokenBucketLimiter;
  /** Inserts scheduled but not finished; past `max` new events are dropped. */
  inflight: { count: number; max: number };
  salts: SaltStore;
  geoWatch: GeoWatch;
  logs: LogThrottle;
}

/** Counts production events in a row without Cloudflare's cf-ipcountry (the managed transform is off
 * or the zone misconfigured); an event with it restarts the count. Never an error: the code works
 * without the headers. */
export interface GeoWatch {
  missesInARow: number;
}

export const GEO_WARN_AFTER = 100;

export function createGeoWatch(): GeoWatch {
  return { missesInARow: 0 };
}

const empty = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

/** The 204 of a switched-off collector. `x-analytics: off` tells the beacon (which is always in the
 * page) to stop sending for the rest of the page session; no other refusal carries it. */
export const ANALYTICS_OFF_HEADER = "x-analytics";
const off = () => new Response(null, { status: 204, headers: { "cache-control": "no-store", [ANALYTICS_OFF_HEADER]: "off" } });

const withHeldBack = (message: string, suppressed: number) => (suppressed > 0 ? `${message} (+${suppressed} similar since the last report)` : message);

interface OwnSite {
  origins: Set<string>;
  hosts: string[];
}

let ownSiteCache: { url: string | undefined; site: OwnSite } | null = null;

/** The storefront's own origins (apex and www) and hosts, from BETTER_AUTH_URL like siteOrigin().
 * Throws on a malformed value (the caller logs it). */
export function ownSite(env: IngestDeps["env"]): OwnSite {
  if (ownSiteCache && ownSiteCache.url === env.BETTER_AUTH_URL) return ownSiteCache.site;
  const base = new URL((env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(/\/+$/, ""));
  const bare = base.hostname.replace(/^www\./, "");
  const hosts = [bare, `www.${bare}`];
  const port = base.port ? `:${base.port}` : "";
  const site = { origins: new Set(hosts.map((host) => `${base.protocol}//${host}${port}`)), hosts };
  ownSiteCache = { url: env.BETTER_AUTH_URL, site };
  return site;
}

function requestOrigin(headers: Headers): string | null {
  const origin = headers.get("origin");
  if (origin && origin !== "null") return origin;
  const referer = headers.get("referer");
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/** GPC, DNT or a prefetch request: nothing is recorded (shared with checkout attribution). */
export function optedOut(headers: Headers): boolean {
  if (headers.get("sec-gpc")?.trim() === "1" || headers.get("dnt")?.trim() === "1") return true;
  const purpose = `${headers.get("sec-purpose") ?? ""} ${headers.get("purpose") ?? ""}`.toLowerCase();
  return purpose.includes("prefetch") || headers.has("next-router-prefetch");
}

/** The body as text; "too_large" past the cap (whatever Content-Length said); "unreadable" when the
 * stream fails (client gone). */
async function readCapped(request: Request): Promise<string | "too_large" | "unreadable"> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BEACON_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return "too_large";
      }
      chunks.push(value);
    }
  } catch {
    return "unreadable";
  }
  return Buffer.concat(chunks).toString("utf8");
}

interface Screened {
  site: OwnSite;
  ua: string;
  ipBucket: string;
  isProduction: boolean;
}

/** Every header-only check, in order: a Response when the event is refused, else what the rest needs. */
function screen(request: Request, deps: IngestDeps): Response | Screened {
  const { env, logs } = deps;
  if (env.ANALYTICS_ENABLED !== "true") return off();
  const deployEnv = readDeployEnv(env);
  if (deployEnv.problem) {
    logs.log("deploy_env", (n) => console.error(withHeldBack(`[analytics] ANALYTICS_ENABLED is true but ${deployEnv.problem}; every event is dropped`, n)));
    return off();
  }

  const headers = request.headers;
  const declared = Number(headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > BEACON_MAX_BYTES) return empty(413);
  if (optedOut(headers)) return empty(204);

  let site: OwnSite;
  try {
    site = ownSite(env);
  } catch {
    logs.log("site_origin", (n) => console.error(withHeldBack("[analytics] BETTER_AUTH_URL is not a valid URL; every event is dropped", n)));
    return empty(204);
  }
  const origin = requestOrigin(headers);
  if (!origin || !site.origins.has(origin)) return empty(204);

  const ua = headers.get("user-agent") ?? "";
  if (isBotUserAgent(ua) || headers.get("x-ammari-verified-bot")?.trim().toLowerCase() === "true") return empty(204);

  const cfIp = headers.get("cf-connecting-ip");
  const bucket = cfIp ? rateLimitBucketForIp(cfIp) : null;
  if (bucket) return { site, ua, ipBucket: bucket, isProduction: deployEnv.isProductionDeploy };
  if (!deployEnv.isProductionDeploy) return { site, ua, ipBucket: "127.0.0.1", isProduction: false };
  logs.log("client_ip", (n) => console.error(withHeldBack("[analytics] missing or invalid CF-Connecting-IP header; events are dropped until the proxy setup is fixed", n)));
  return empty(204);
}

/** The production warning when Cloudflare's location headers stop arriving (§3.4). */
function watchGeo(deps: IngestDeps, geo: Geo): void {
  if (geo.country) {
    deps.geoWatch.missesInARow = 0;
    return;
  }
  deps.geoWatch.missesInARow += 1;
  if (deps.geoWatch.missesInARow < GEO_WARN_AFTER) return;
  deps.geoWatch.missesInARow = 0;
  deps.logs.log("geo", (n) =>
    console.warn(
      withHeldBack(
        `[analytics] ${GEO_WARN_AFTER} events in a row without cf-ipcountry: Cloudflare visitor location headers look off (docs/plans/visitor-analytics.md §3.4); city/region/country are stored as unknown`,
        n,
      ),
    ),
  );
}

function eventRow(event: BeaconEvent, context: { now: Date; day: string; key: Buffer; ua: string; headers: Headers; geo: Geo }) {
  const { device, browser } = parseUserAgent(context.ua, context.headers.get("sec-ch-ua-mobile"));
  return {
    occurredAt: context.now,
    day: context.day,
    visitorKey: context.key,
    eventType: event.eventType,
    path: event.path,
    productId: event.productId,
    referrerHost: event.referrerHost,
    utmSource: event.utmSource,
    utmMedium: event.utmMedium,
    utmCampaign: event.utmCampaign,
    source: classifySource({ utmSource: event.utmSource, referrerHost: event.referrerHost, ua: context.ua }),
    device,
    browser,
    ...context.geo,
  } satisfies typeof analyticsEvents.$inferInsert;
}

/** Hands the insert to `after()`, within the in-flight cap. Statistics only: a failure is logged
 * (name and Postgres code, never values; at most hourly) and never retried. */
function scheduleInsert(deps: IngestDeps, row: typeof analyticsEvents.$inferInsert): boolean {
  if (deps.inflight.count >= deps.inflight.max) {
    deps.logs.log("inflight", (n) => console.warn(withHeldBack(`[analytics] ${deps.inflight.max} inserts already waiting; events are dropped (database slow or a flood)`, n)));
    return false;
  }
  deps.inflight.count += 1;
  deps.schedule(async () => {
    try {
      await deps.db.insert(analyticsEvents).values(row);
    } catch (error) {
      const fields = errorLogFields(error);
      deps.logs.log(`insert:${String(fields.code)}`, (n) => console.error(withHeldBack("[analytics] event insert failed", n), fields));
    } finally {
      deps.inflight.count -= 1;
    }
  });
  return true;
}

export async function handleBeacon(request: Request, deps: IngestDeps): Promise<Response> {
  const screened = screen(request, deps);
  if (screened instanceof Response) return screened;
  const { site, ua, ipBucket, isProduction } = screened;

  const body = await readCapped(request);
  if (body === "too_large") return empty(413);
  if (body === "unreadable") return empty(400);
  const parsed = parseBeaconPayload(body, site.hosts);
  if (!parsed.ok) return empty(400);

  const now = deps.now();
  const day = jakartaDate(now);
  let salt: Buffer;
  try {
    salt = await deps.salts.get(deps.db, day);
  } catch (error) {
    if (error instanceof SaltDayWentBackError) return empty(503);
    const fields = errorLogFields(error);
    deps.logs.log("salt", (n) => console.error(withHeldBack("[analytics] salt unavailable; events are dropped", n), fields));
    return empty(503);
  }

  // Limiter keys are HMACs too, so no raw address sits in memory.
  if (!deps.globalLimiter.take("all")) return empty(429);
  if (!deps.ipLimiter.take(visitorKey(salt, ipBucket, "").toString("hex"))) return empty(429);
  const key = visitorKey(salt, ipBucket, ua);
  if (!deps.limiter.take(key.toString("hex"))) return empty(429);

  const geo = readGeo(request.headers);
  if (isProduction) watchGeo(deps, geo);
  const row = eventRow(parsed.event, { now, day, key, ua, headers: request.headers, geo });
  return scheduleInsert(deps, row) ? empty(204) : empty(503);
}
