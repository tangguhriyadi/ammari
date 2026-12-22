import "server-only";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { ANALYTICS_SALT_BYTES, analyticsSalts } from "@ammari/db/schema";
import type { Database } from "@/lib/db";

// The per-day salt (docs/plans/visitor-analytics.md §2). One row per Jakarta day in analytics_salts,
// shared by every web process (both prod slots during a flip agree on it). The first request of a day
// creates it and, in the same statement, deletes every older day's salt, so yesterday's visitor keys
// can never be recomputed. Cached in process memory for the day: after the first request the ingest
// does no DB read for it. The hourly rollup (S4) repeats the delete as a backstop, so a quiet night
// still loses yesterday's salt within the hour (collection starts only after S4, plan §10).

function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new Error("analytics salt row is not bytea");
}

async function loadSalt(db: Database, day: string, fresh: Buffer): Promise<Buffer> {
  const rows = await db.execute<{ salt: unknown }>(sql`
    with gone as (
      delete from analytics_salts where day < ${day}::date
    ), created as (
      insert into analytics_salts (day, salt) values (${day}::date, ${fresh})
      on conflict (day) do nothing
      returning salt
    )
    select salt from created
    union all
    select salt from analytics_salts where day = ${day}::date
    limit 1
  `);
  if (rows[0]) return asBuffer(rows[0].salt);
  // Another process inserted the row while this statement waited on the conflict: the statement's own
  // snapshot predates that commit, so read it again in a new statement.
  const [row] = await db.select({ salt: analyticsSalts.salt }).from(analyticsSalts).where(eq(analyticsSalts.day, day));
  if (!row) throw new Error("analytics salt missing after insert");
  return asBuffer(row.salt);
}

/** The process clock went back past a day it already salted: an older day's salt is never recreated
 * (it may already be deleted, and re-inserting it would undo the deletion). */
export class SaltDayWentBackError extends Error {
  constructor() {
    super("analytics day is older than the newest salted day");
    this.name = "SaltDayWentBackError";
  }
}

export interface SaltStore {
  get(db: Database, day: string): Promise<Buffer>;
}

/** After a failed load, requests fail fast for this long instead of each hitting the database. */
export const SALT_FAILURE_COOLDOWN_MS = 5_000;

/** One store per process (the route module holds it). Concurrent first requests of a day share one
 * load; a failed load is remembered for SALT_FAILURE_COOLDOWN_MS, then retried. */
export function createSaltStore(options: { random?: () => Buffer; now?: () => number } = {}): SaltStore {
  const random = options.random ?? (() => randomBytes(ANALYTICS_SALT_BYTES));
  const now = options.now ?? Date.now;
  let cached: { day: string; salt: Buffer } | null = null;
  let pending: { day: string; promise: Promise<Buffer> } | null = null;
  let failure: { until: number; error: unknown } | null = null;
  return {
    async get(db, day) {
      if (cached?.day === day) return cached.salt;
      if (cached && day < cached.day) throw new SaltDayWentBackError();
      if (pending?.day === day) return pending.promise;
      if (failure && now() < failure.until) throw failure.error;
      const promise = loadSalt(db, day, random()).then(
        (salt) => {
          cached = { day, salt };
          pending = null;
          failure = null;
          return salt;
        },
        (error: unknown) => {
          pending = null;
          failure = { until: now() + SALT_FAILURE_COOLDOWN_MS, error };
          throw error;
        },
      );
      pending = { day, promise };
      return promise;
    },
  };
}
