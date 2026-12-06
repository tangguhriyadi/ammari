import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  ingestMidtransPayoutEmail,
  MidtransPayoutVerifyTimeoutError,
  type IngestMidtransPayoutInput,
  type IngestMidtransPayoutResult,
  type MidtransPayoutAdmissionVerdict,
} from "@ammari/accounting/midtrans-payout/ingest";
import type { Database } from "@ammari/accounting/ledger-write";
import { MidtransPayoutTemporaryError } from "@ammari/accounting/midtrans-payout/verify";
import { authIpThrottle, MIDTRANS_PAYOUT_RAW_MAX_BYTES } from "@ammari/db/schema";
import { runMidtransPayoutPosting } from "@/lib/accounting/midtrans-payout";

// POST /api/inbound/midtrans-payout-email (docs/plans/midtrans-payout-email.md §3.3, §9). The Cloudflare Email
// Worker (infra/cloudflare/payout-email-worker) posts the raw bytes of a candidate Midtrans "Payout Request"
// email here. The checks run in this order and each one fails closed:
//   1. feature switch: no MIDTRANS_PAYOUT_EMAIL_HMAC_KEY → 503 (nothing happens in an environment without a key);
//   2. size: Content-Length required (411) and ≤ 512 KiB, and the body is read with a hard cap → 413;
//   3. HMAC: X-Ammari-Timestamp within ±300 s and X-Ammari-Signature over the bytes actually read → 401.
//      Nothing is stored; only a counter row (its own bucket) and a log line;
//   4. verify (§4) with an overall deadline (DNS included); past it → 503, nothing stored;
//   5. rate limit PER VERDICT, after verify and before storing: authenticated emails (fresh or dkim_expired) and
//      DKIM-rejected junk have separate rolling-hour buckets, so junk sent to payout@in… (spoofed From) can never
//      spend the budget of genuine Midtrans mail → 429, nothing stored;
//   6. store (ingest.ts: idempotent on raw_sha256; a replay inside the window → 200 {status: "duplicate"}).
// Answers carry only {status} or {error: <generic code>}, never a parsed value. Logs never carry the body, the
// subject, names, amounts or account digits: only outcome, HTTP status, byte size, row id, payout id and codes.
//
// Retryable answers (429, 503, 5xx) make the Worker fail the delivery temporarily, so Gmail retries it. Midtrans
// signatures are valid for only 2 hours (§4.3): a retry that arrives after x= is stored as dkim_expired
// ("Perlu dicek"), never lost. This endpoint therefore never queues or defers: it verifies and stores in the
// request, or answers with an error.
//
// After the store committed (§3.3 step 7): a `pending` row (or a `payout_conflict` duplicate, which holds its live
// row) schedules a posting run scoped to W12 through `deps.afterIngest` (route.ts passes Next's `after`, so it runs
// once the answer is sent). The run is the one the cron and "Posting sekarang" use, under the same run lock; a busy
// or failed run leaves the row `pending` for the 15-minute cron. Ingest never fails because of posting.

export const MIDTRANS_PAYOUT_INBOUND_PATH = "/api/inbound/midtrans-payout-email";
export const TIMESTAMP_SKEW_SECONDS = 300;
/** Below the Worker's 10 s fetch timeout, so a slow verification is answered (503) rather than cut off. */
export const VERIFY_TIMEOUT_MS = 6_000;
const THROTTLE_WINDOW_SECONDS = 60 * 60;
/** 48 random bytes in base64 are 64 characters (§9.1); anything this short is a mistake, and the endpoint stays off. */
export const MIN_HMAC_KEY_LENGTH = 32;

/** Rolling-hour buckets in auth_ip_throttle (its `ip` column holds the key; no IP is involved). Only admitted
 * requests are recorded, so a flood past the limit neither keeps the window full nor writes more rows. */
export const INBOUND_THROTTLE = {
  authenticated: { key: "inbound:midtrans_payout:authenticated", max: 30 },
  rejected: { key: "inbound:midtrans_payout:rejected", max: 60 },
  /** Counted only (log code); a bad signature always answers 401. Past the max nothing more is written. */
  unauthorized: { key: "inbound:midtrans_payout:unauthorized", max: 120 },
} as const;

export interface InboundDeps {
  db: Database;
  /** MIDTRANS_PAYOUT_EMAIL_HMAC_KEY; empty or missing switches the endpoint off (503). */
  hmacKey: string | undefined;
  now?: () => Date;
  /** Test seam: a stubbed DKIM key resolver. */
  resolver?: IngestMidtransPayoutInput["resolver"];
  verifyTimeoutMs?: number;
  log?: (event: InboundLogEvent) => void;
  /** Schedules work after the answer (route.ts: Next's `after`). Unset: no post-commit posting run (the cron posts). */
  afterIngest?: (task: () => Promise<void>) => void;
  /** Test seam: the post-commit W12 run (default runMidtransPayoutPosting). */
  postPayouts?: (db: Database) => Promise<unknown>;
}

export interface InboundLogEvent {
  event: "midtrans_payout_inbound";
  outcome: string;
  httpStatus: number;
  bytes?: number;
  id?: string | null;
  payoutId?: string | null;
  code?: string;
  /** HMAC failures in the last hour, this one included. */
  hmacFailures?: number;
  error?: string;
}

class InboundThrottledError extends Error {
  constructor(readonly verdict: MidtransPayoutAdmissionVerdict) {
    super(`midtrans payout inbound: ${verdict} bucket is full`);
    this.name = "InboundThrottledError";
  }
}

const defaultLog = (event: InboundLogEvent) => console.info(JSON.stringify(event));

export async function handleMidtransPayoutInbound(request: Request, deps: InboundDeps): Promise<Response> {
  const log = deps.log ?? defaultLog;
  try {
    return await handle(request, deps, log);
  } catch (error) {
    // Anything not answered on purpose (an aborted body stream, a database outage while counting): a logged,
    // retryable 500, never Next's bare default.
    log({ event: "midtrans_payout_inbound", httpStatus: 500, outcome: "error", error: errorLabel(error) });
    return Response.json({ error: "internal" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

async function handle(request: Request, deps: InboundDeps, log: (event: InboundLogEvent) => void): Promise<Response> {
  const now = deps.now ?? (() => new Date());
  const answer = (httpStatus: number, body: Record<string, string>, event: Omit<InboundLogEvent, "event" | "httpStatus">, headers: Record<string, string> = {}) => {
    log({ event: "midtrans_payout_inbound", httpStatus, ...event });
    return Response.json(body, { status: httpStatus, headers: { "Cache-Control": "no-store", ...headers } });
  };

  // 1. Feature switch.
  const key = deps.hmacKey?.trim();
  if (!key) return answer(503, { error: "unavailable" }, { outcome: "disabled" });
  if (key.length < MIN_HMAC_KEY_LENGTH) return answer(503, { error: "unavailable" }, { outcome: "disabled", code: "key_too_short" });

  // 2. Size.
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d{1,9}$/.test(declared)) return answer(411, { error: "length_required" }, { outcome: "no_length" });
  const declaredBytes = Number(declared);
  if (declaredBytes > MIDTRANS_PAYOUT_RAW_MAX_BYTES) return answer(413, { error: "too_large" }, { outcome: "too_large", bytes: declaredBytes });
  const body = await readCapped(request.body, MIDTRANS_PAYOUT_RAW_MAX_BYTES);
  if (body === "too_large") return answer(413, { error: "too_large" }, { outcome: "too_large" });
  if (body.length !== declaredBytes || body.length === 0) return answer(400, { error: "bad_request" }, { outcome: "length_mismatch", bytes: body.length });

  // 3. HMAC + timestamp.
  if (!signatureValid(request.headers, body, key, now())) {
    // The counter is diagnosis only: if it cannot be written, the answer is still 401 (logged as such).
    let code = "hmac_fail";
    try {
      if (!(await chargeBucket(deps.db, INBOUND_THROTTLE.unauthorized))) code = "hmac_fail_flood";
    } catch (error) {
      code = `hmac_fail_uncounted:${errorLabel(error)}`;
    }
    return answer(401, { error: "unauthorized" }, { outcome: "bad_signature", bytes: body.length, code });
  }

  // 4–6. Verify (bounded), rate limit per verdict, store.
  let result: IngestMidtransPayoutResult;
  try {
    result = await ingestMidtransPayoutEmail(deps.db, {
      raw: body,
      route: "email_worker",
      resolver: deps.resolver,
      now: now(),
      verifyTimeoutMs: deps.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS,
      admit: async (verdict) => {
        if (!(await chargeBucket(deps.db, INBOUND_THROTTLE[verdict]))) throw new InboundThrottledError(verdict);
      },
    });
  } catch (error) {
    if (error instanceof InboundThrottledError) {
      return answer(429, { error: "rate_limited" }, { outcome: "rate_limited", bytes: body.length, code: error.verdict }, { "Retry-After": "600" });
    }
    if (error instanceof MidtransPayoutVerifyTimeoutError || error instanceof MidtransPayoutTemporaryError) {
      return answer(503, { error: "unavailable" }, { outcome: "retryable", bytes: body.length, code: error.code }, { "Retry-After": "60" });
    }
    if (error instanceof RangeError && /-byte cap$/.test(error.message)) {
      // verify's own size guard only (unreachable after the cap above, kept as a second line). Any other
      // RangeError is a bug: 500 (retryable), never a 413 that would make the Worker bounce the email for good.
      return answer(413, { error: "too_large" }, { outcome: "too_large", bytes: body.length });
    }
    // Name and SQLSTATE only: a driver message or detail can quote row values.
    return answer(500, { error: "internal" }, { outcome: "error", bytes: body.length, error: errorLabel(error) });
  }

  const status = result.status;
  if (deps.afterIngest && (status === "pending" || (result.status === "duplicate" && result.reason === "payout_conflict"))) {
    const post = deps.postPayouts ?? runMidtransPayoutPosting;
    const payoutId = result.payoutId;
    try {
      deps.afterIngest(async () => {
        try {
          await post(deps.db);
        } catch (error) {
          log({ event: "midtrans_payout_inbound", httpStatus: 200, outcome: "posting_failed", payoutId, error: errorLabel(error) });
        }
      });
    } catch (error) {
      // Scheduling itself failed (e.g. outside a request scope): the row is stored, the cron posts it.
      log({ event: "midtrans_payout_inbound", httpStatus: 200, outcome: "posting_not_scheduled", payoutId, error: errorLabel(error) });
    }
  }
  return answer(
    200,
    { status },
    {
      outcome: "stored",
      bytes: body.length,
      id: result.id ?? (result.status === "duplicate" ? result.existingId : null),
      payoutId: "payoutId" in result ? result.payoutId : null,
      code: result.status === "rejected" || result.status === "needs_review" || result.status === "duplicate" ? result.reason : status,
    },
  );
}

/** Records one attempt in `bucket` if it has room, atomically: the per-key advisory lock serialises concurrent
 * callers, and the conditional INSERT … SELECT … WHERE count < max RETURNING writes only when admitted. Returns
 * whether it was admitted. */
async function chargeBucket(db: Database, bucket: { key: string; max: number }): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${bucket.key}))`);
    const inserted = await tx.execute(sql`
      insert into ${authIpThrottle} (ip)
      select ${bucket.key}
      where (
        select count(*) from ${authIpThrottle}
        where ${authIpThrottle.ip} = ${bucket.key}
          and ${authIpThrottle.createdAt} > now() - make_interval(secs => ${THROTTLE_WINDOW_SECONDS})
      ) < ${bucket.max}
      returning id`);
    return inserted.length > 0;
  });
}

/** Reads the body, aborting as soon as it passes `cap` bytes (a missing or lying Content-Length cannot get
 * around it). */
async function readCapped(stream: ReadableStream<Uint8Array> | null, cap: number): Promise<Buffer | "too_large"> {
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/** X-Ammari-Signature: v1=<hex HMAC-SHA256(key, timestamp + "." + hex SHA-256(body))>, X-Ammari-Timestamp within
 * ±300 s. The key is the secret's text as set (trimmed), on both sides. */
export function signatureValid(headers: Headers, body: Buffer, key: string, now: Date): boolean {
  const timestamp = headers.get("x-ammari-timestamp");
  const signature = /^v1=([0-9a-f]{64})$/.exec(headers.get("x-ammari-signature") ?? "")?.[1];
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signature) return false;
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > TIMESTAMP_SKEW_SECONDS) return false;
  const expected = createHmac("sha256", key).update(`${timestamp}.${createHash("sha256").update(body).digest("hex")}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

/** The error's name and the first SQLSTATE-like code on its cause chain (drizzle wraps the driver error as
 * `cause`). Never the message: a driver message or detail can quote row values. */
function errorLabel(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth++) {
    const code = "code" in current ? current.code : undefined;
    if (typeof code === "string" && /^[A-Z0-9_]{1,40}$/i.test(code)) return `${name}:${code}`;
    current = "cause" in current ? current.cause : undefined;
  }
  return name;
}
