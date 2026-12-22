import { after } from "next/server";
import { defaultDb } from "@/lib/db";
import { createGeoWatch, handleBeacon } from "@/lib/analytics/ingest";
import { LogThrottle } from "@/lib/analytics/log-throttle";
import { TokenBucketLimiter } from "@/lib/analytics/rate-limit";
import { createSaltStore } from "@/lib/analytics/salt";

// `POST /api/a`: the first-party visitor-analytics beacon (docs/plans/visitor-analytics.md §3.2). The
// path is short and neutral on purpose (ad blockers match "analytics"/"collect"). Public: Caddy only
// hides /api/internal/*. Off unless ANALYTICS_ENABLED=true. All logic and its tests live in
// lib/analytics/ingest.ts; this file only holds the process-wide state and wires Next's `after()`,
// which runs the insert once the 204 is sent.

export const dynamic = "force-dynamic";

// The whole process: 50 events a second, bursts of 200 (far above real traffic; the ceiling a flood
// from many addresses can push into the five-connection DB pool that checkout shares).
const globalLimiter = new TokenBucketLimiter({ capacity: 200, refillPerSecond: 50, maxKeys: 1 });
// Per address (a whole office or carrier NAT shares one): 300 a minute, bursts of 100.
const ipLimiter = new TokenBucketLimiter({ capacity: 100, refillPerSecond: 5, maxKeys: 50_000 });
// Per visitor: 60 a minute, bursts of 20 (a fast reader clicking through products).
const limiter = new TokenBucketLimiter({ capacity: 20, refillPerSecond: 1, maxKeys: 50_000 });
// Inserts waiting for a pool connection; more means the database is slow or this is a flood.
const inflight = { count: 0, max: 100 };
const salts = createSaltStore();
const geoWatch = createGeoWatch();
const logs = new LogThrottle();

export function POST(request: Request): Promise<Response> {
  return handleBeacon(request, {
    db: defaultDb,
    env: process.env,
    now: () => new Date(),
    schedule: (task) => after(task),
    globalLimiter,
    ipLimiter,
    limiter,
    inflight,
    salts,
    geoWatch,
    logs,
  });
}
