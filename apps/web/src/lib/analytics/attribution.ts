import "server-only";
import { sql } from "drizzle-orm";
import { readDeployEnv } from "@ammari/commerce/deploy-env";
import { errorLogFields } from "@ammari/commerce/errors";
import { jakartaDate } from "@ammari/commerce/jakarta-day";
import { rateLimitBucketForIp } from "@/lib/cart/ip-bucket";
import type { Database } from "@/lib/db";
import { isBotUserAgent } from "./bots";
import { optedOut } from "./ingest";
import { LogThrottle } from "./log-throttle";
import { createSaltStore, type SaltStore } from "./salt";
import { visitorKey } from "./visitor-key";

// Purchase attribution (docs/plans/visitor-analytics.md §4): after `placeOrder` succeeds, the server
// computes the visitor key of the request that placed it, from the same inputs and the same day's salt
// as the beacon, and stores it in analytics_order_attribution so a paid order joins its session. No
// client value is trusted. Runs after the response, outside the order's transaction; a failure only logs
// and can never fail or undo the order. Skipped when analytics is off, on GPC/DNT, for a bot, and when
// the address is unknown in production.

export type AttributionResult = "recorded" | "off" | "opted_out" | "bot" | "no_address" | "salt_failed" | "failed";

export interface AttributionDeps {
  db: Database;
  env: Readonly<Record<string, string | undefined>>;
  salts: SaltStore;
  logs: LogThrottle;
}

/** What is needed from the placing request, copied before the response so the later task never reads
 * request state. */
export interface AttributionRequest {
  headers: Headers;
  /** When the order was placed (read in the action, before the response): the salt day is this
   * instant's Jakarta day, so a task that runs after midnight still uses the day the beacon used. If
   * that day's salt is already gone the attribution is skipped, never keyed under another day's salt. */
  at: Date;
}

export async function recordOrderAttribution(deps: AttributionDeps, orderId: string, request: AttributionRequest): Promise<AttributionResult> {
  const { env, logs } = deps;
  if (env.ANALYTICS_ENABLED !== "true") return "off";
  const deployEnv = readDeployEnv(env);
  if (deployEnv.problem) {
    logs.log("deploy_env", () => console.error(`[analytics] ANALYTICS_ENABLED is true but ${deployEnv.problem}; order attribution is skipped`));
    return "off";
  }
  const headers = request.headers;
  if (optedOut(headers)) return "opted_out";
  const ua = headers.get("user-agent") ?? "";
  if (isBotUserAgent(ua) || headers.get("x-ammari-verified-bot")?.trim().toLowerCase() === "true") return "bot";

  const cfIp = headers.get("cf-connecting-ip");
  let ipBucket = cfIp ? rateLimitBucketForIp(cfIp) : null;
  if (!ipBucket) {
    if (deployEnv.isProductionDeploy) {
      logs.log("client_ip", () => console.error("[analytics] missing or invalid CF-Connecting-IP header; order attribution is skipped until the proxy setup is fixed"));
      return "no_address";
    }
    ipBucket = "127.0.0.1";
  }

  try {
    let salt: Buffer;
    try {
      salt = await deps.salts.get(deps.db, jakartaDate(request.at));
    } catch (error) {
      logs.log("salt", () => console.error("[analytics] salt unavailable; order attribution is skipped", errorLogFields(error)));
      return "salt_failed";
    }
    const key = visitorKey(salt, ipBucket, ua);
    // The placing instant and its Jakarta day come from the order row itself, so the day always agrees
    // with the order, not with when this task happened to run. A repeat submit finds the row and keeps it.
    await deps.db.execute(sql`
      insert into analytics_order_attribution (order_id, visitor_key, day, placed_at)
      select o.id, ${key}, (o.created_at at time zone 'Asia/Jakarta')::date, o.created_at
      from orders o where o.id = ${orderId}
      on conflict (order_id) do nothing
    `);
    return "recorded";
  } catch (error) {
    const fields = errorLogFields(error);
    logs.log(`attribution:${String(fields.code)}`, () => console.error("[analytics] order attribution failed; the order is unaffected", fields));
    return "failed";
  }
}

const runtime = { salts: createSaltStore(), logs: new LogThrottle() };

/** The process-wide dependencies for the checkout action (one salt cache, one log throttle). */
export function buildAttributionRuntime(db: Database): AttributionDeps {
  return { db, env: process.env, salts: runtime.salts, logs: runtime.logs };
}
