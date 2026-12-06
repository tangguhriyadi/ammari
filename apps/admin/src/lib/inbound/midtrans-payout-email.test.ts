import { createHash, createHmac, randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Database } from "@ammari/accounting/ledger-write";
import { authIpThrottle, midtransPayoutCoverage, midtransPayoutEmails } from "@ammari/db/schema";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import {
  buildPayoutMime,
  generateTestKey,
  keyName,
  signMessage,
  stubResolver,
  type TestKey,
} from "../../../../../packages/accounting/test/midtrans-payout/fixtures";
import {
  handleMidtransPayoutInbound,
  INBOUND_THROTTLE,
  MIDTRANS_PAYOUT_INBOUND_PATH,
  type InboundDeps,
  type InboundLogEvent,
} from "./midtrans-payout-email";

// docs/plans/midtrans-payout-email.md §3.3, §9 and §11 row 3: the Worker's ingest endpoint against the real
// 0071/0072 constraints on `ammari_test`, each test in one rolled-back transaction. DKIM keys come from a stub
// resolver (fixtures from the Session 2 ingest tests); every name and digit is made up.

const NOW = new Date("2026-12-04T03:00:00Z");
const HMAC_KEY = "test-only-hmac-key-not-a-secret-0123456789";
const BODY_MARKER = "Sejahtera"; // in the fixture's account name; must never reach a log line

let dkimKey: TestKey;
beforeAll(() => {
  dkimKey = generateTestKey();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function freshPayoutId(): string {
  const id = `P${randomInt(100_000_000, 999_999_999)}${randomInt(100, 999)}`;
  // The logging test looks for the fixture's account digits in the log lines: never let a random id contain them.
  return id.includes("5678") ? freshPayoutId() : id;
}

async function genuineEmail(): Promise<Buffer> {
  return Buffer.from(await signMessage(buildPayoutMime({ payoutId: freshPayoutId() }), dkimKey));
}

/** Spoofed From, no DKIM at all: what anyone can send to payout@in…. */
function junkEmail(): Buffer {
  return Buffer.from(buildPayoutMime({ payoutId: freshPayoutId(), subject: `Payout Request ${randomInt(1e9)}` }));
}

function sign(body: Buffer, timestamp: number, key = HMAC_KEY): string {
  const digest = createHash("sha256").update(body).digest("hex");
  return `v1=${createHmac("sha256", key).update(`${timestamp}.${digest}`).digest("hex")}`;
}

interface RequestOptions {
  timestamp?: number;
  signature?: string;
  contentLength?: string | null;
  body?: BodyInit;
}

function inboundRequest(body: Buffer, options: RequestOptions = {}): Request {
  const timestamp = options.timestamp ?? Math.floor(NOW.getTime() / 1000);
  const headers = new Headers({
    "content-type": "message/rfc822",
    "x-ammari-timestamp": String(timestamp),
    "x-ammari-signature": options.signature ?? sign(body, timestamp),
  });
  const contentLength = options.contentLength === undefined ? String(body.length) : options.contentLength;
  if (contentLength !== null) headers.set("content-length", contentLength);
  return new Request(`https://admin.example.test${MIDTRANS_PAYOUT_INBOUND_PATH}`, {
    method: "POST",
    headers,
    body: options.body ?? new Uint8Array(body),
    duplex: "half",
  } as RequestInit);
}

function harness(tx: TestTx, overrides: Partial<InboundDeps> = {}) {
  const events: InboundLogEvent[] = [];
  const deps: InboundDeps = {
    db: tx as unknown as Database,
    hmacKey: HMAC_KEY,
    now: () => NOW,
    resolver: stubResolver({ [keyName()]: dkimKey }),
    log: (event) => events.push(event),
    ...overrides,
  };
  return { events, send: (request: Request) => handleMidtransPayoutInbound(request, deps) };
}

async function rowsFor(tx: TestTx, body: Buffer) {
  return tx
    .select()
    .from(midtransPayoutEmails)
    .where(eq(midtransPayoutEmails.rawSha256, createHash("sha256").update(body).digest("hex")));
}

async function fillBucket(tx: TestTx, key: string, count: number) {
  await tx.delete(authIpThrottle).where(eq(authIpThrottle.ip, key));
  if (count > 0) await tx.insert(authIpThrottle).values(Array.from({ length: count }, () => ({ ip: key })));
}

describe("feature switch", () => {
  test.each([[undefined], [""], ["   "], ["short-key"]])("no usable HMAC key (%j) → 503, nothing read or stored", async (hmacKey) => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const { send } = harness(tx, { hmacKey });
      const response = await send(inboundRequest(body));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "unavailable" });
      expect(await rowsFor(tx, body)).toHaveLength(0);
    });
  });
});

describe("HMAC + timestamp", () => {
  test("a valid signature is stored and answers only {status}", async () => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const response = await harness(tx).send(inboundRequest(body));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "pending" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await rowsFor(tx, body)).toHaveLength(1);
    });
  });

  test.each([
    ["wrong key", (body: Buffer, ts: number) => ({ signature: sign(body, ts, "another-key") })],
    ["signature over other bytes", (_body: Buffer, ts: number) => ({ signature: sign(Buffer.from("other"), ts) })],
    ["malformed signature", () => ({ signature: "v1=zz" })],
    ["missing signature", () => ({ signature: "" })],
    ["timestamp 301 s old", (body: Buffer, ts: number) => ({ timestamp: ts - 301, signature: sign(body, ts - 301) })],
    ["timestamp 301 s ahead", (body: Buffer, ts: number) => ({ timestamp: ts + 301, signature: sign(body, ts + 301) })],
  ])("%s → 401, nothing stored, failure counted", async (_name, make) => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const ts = Math.floor(NOW.getTime() / 1000);
      const { send, events } = harness(tx);
      const response = await send(inboundRequest(body, make(body, ts)));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
      expect(await rowsFor(tx, body)).toHaveLength(0);
      expect(await tx.select().from(authIpThrottle).where(eq(authIpThrottle.ip, INBOUND_THROTTLE.unauthorized.key))).not.toHaveLength(0);
      expect(events.at(-1)).toMatchObject({ outcome: "bad_signature", httpStatus: 401 });
    });
  });

  test("a timestamp 300 s old is still inside the window", async () => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const ts = Math.floor(NOW.getTime() / 1000) - 300;
      const response = await harness(tx).send(inboundRequest(body, { timestamp: ts, signature: sign(body, ts) }));
      expect(response.status).toBe(200);
    });
  });
});

describe("size", () => {
  test("Content-Length above 512 KiB → 413 before reading", async () => {
    await withRollback(async (tx) => {
      const body = Buffer.alloc(524_289, 0x61);
      const response = await harness(tx).send(inboundRequest(body));
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ error: "too_large" });
    });
  });

  test("a lying Content-Length cannot get around the cap: reading aborts at the limit → 413", async () => {
    await withRollback(async (tx) => {
      const body = Buffer.alloc(600_000, 0x61);
      const response = await harness(tx).send(inboundRequest(body, { contentLength: "100" }));
      expect(response.status).toBe(413);
    });
  });

  test("no Content-Length → 411", async () => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(body));
          controller.close();
        },
      });
      const response = await harness(tx).send(inboundRequest(body, { contentLength: null, body: stream }));
      expect(response.status).toBe(411);
    });
  });

  test("a body shorter than its Content-Length → 400, nothing stored", async () => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const response = await harness(tx).send(inboundRequest(body, { contentLength: String(body.length + 10) }));
      expect(response.status).toBe(400);
      expect(await rowsFor(tx, body)).toHaveLength(0);
    });
  });
});

describe("rate limit: separate buckets for authenticated mail and DKIM-rejected junk", () => {
  test("a full rejected bucket throttles junk (429, nothing stored) but never a genuine email", async () => {
    await withRollback(async (tx) => {
      await fillBucket(tx, INBOUND_THROTTLE.rejected.key, INBOUND_THROTTLE.rejected.max);
      await fillBucket(tx, INBOUND_THROTTLE.authenticated.key, 0);
      const { send } = harness(tx);

      const junk = junkEmail();
      const throttled = await send(inboundRequest(junk));
      expect(throttled.status).toBe(429);
      expect(await throttled.json()).toEqual({ error: "rate_limited" });
      expect(await rowsFor(tx, junk)).toHaveLength(0);

      const genuine = await genuineEmail();
      const accepted = await send(inboundRequest(genuine));
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({ status: "pending" });
    });
  });

  test("a full authenticated bucket throttles genuine mail (429, nothing stored); junk lands in its own bucket", async () => {
    await withRollback(async (tx) => {
      await fillBucket(tx, INBOUND_THROTTLE.authenticated.key, INBOUND_THROTTLE.authenticated.max);
      await fillBucket(tx, INBOUND_THROTTLE.rejected.key, 0);
      const { send } = harness(tx);

      const genuine = await genuineEmail();
      const throttled = await send(inboundRequest(genuine));
      expect(throttled.status).toBe(429);
      expect(await rowsFor(tx, genuine)).toHaveLength(0);

      const junk = junkEmail();
      const stored = await send(inboundRequest(junk));
      expect(await stored.json()).toEqual({ status: "rejected" });
      const [row] = await rowsFor(tx, junk);
      // DKIM-failed junk keeps no bytes (§9.3).
      expect(row).toMatchObject({ status: "rejected", rejectReason: "dkim_missing", rawMime: null });
    });
  });

  test("a request turned away by the limit is not recorded, so the window clears on its own", async () => {
    await withRollback(async (tx) => {
      await fillBucket(tx, INBOUND_THROTTLE.rejected.key, INBOUND_THROTTLE.rejected.max);
      const { send } = harness(tx);
      for (let i = 0; i < 3; i++) expect((await send(inboundRequest(junkEmail()))).status).toBe(429);
      expect(await tx.select().from(authIpThrottle).where(eq(authIpThrottle.ip, INBOUND_THROTTLE.rejected.key))).toHaveLength(INBOUND_THROTTLE.rejected.max);
    });
  });

  test("a replay of a stored genuine email never spends the authenticated budget", async () => {
    await withRollback(async (tx) => {
      await fillBucket(tx, INBOUND_THROTTLE.authenticated.key, 0);
      const { send } = harness(tx);
      const body = await genuineEmail();
      for (let i = 0; i < 5; i++) expect((await send(inboundRequest(body))).status).toBe(200);
      expect(await tx.select().from(authIpThrottle).where(eq(authIpThrottle.ip, INBOUND_THROTTLE.authenticated.key))).toHaveLength(1);
    });
  });

  test("bad signatures never spend either email bucket", async () => {
    await withRollback(async (tx) => {
      await fillBucket(tx, INBOUND_THROTTLE.authenticated.key, 0);
      await fillBucket(tx, INBOUND_THROTTLE.rejected.key, 0);
      const { send } = harness(tx);
      const body = await genuineEmail();
      for (let i = 0; i < 5; i++) await send(inboundRequest(body, { signature: sign(body, 1, "wrong") }));
      expect(await tx.select().from(authIpThrottle).where(eq(authIpThrottle.ip, INBOUND_THROTTLE.authenticated.key))).toHaveLength(0);
      expect(await tx.select().from(authIpThrottle).where(eq(authIpThrottle.ip, INBOUND_THROTTLE.rejected.key))).toHaveLength(0);
    });
  });
});

describe("idempotency and retryable failures", () => {
  test("the same signed request replayed inside the window → 200 duplicate, still one row", async () => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const { send } = harness(tx);
      expect(await (await send(inboundRequest(body))).json()).toEqual({ status: "pending" });
      const replay = await send(inboundRequest(body));
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual({ status: "duplicate" });
      expect(await rowsFor(tx, body)).toHaveLength(1);
    });
  });

  test("verification past its deadline (a DNS server that never answers) → 503, nothing stored", async () => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const hanging = () => new Promise<string[][]>(() => {});
      const { send, events } = harness(tx, { resolver: hanging, verifyTimeoutMs: 50 });
      const response = await send(inboundRequest(body));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "unavailable" });
      expect(events.at(-1)).toMatchObject({ outcome: "retryable", code: "verify_timeout" });
      expect(await rowsFor(tx, body)).toHaveLength(0);
    });
  });

  test("a temporary DNS failure on the Midtrans key → 503, nothing stored", async () => {
    await withRollback(async (tx) => {
      const body = await genuineEmail();
      const failing = stubResolver({ [keyName()]: dkimKey }, { [keyName()]: "ESERVFAIL" });
      const response = await harness(tx, { resolver: failing }).send(inboundRequest(body));
      expect(response.status).toBe(503);
      expect(await rowsFor(tx, body)).toHaveLength(0);
    });
  });
});

describe("the post-commit W12 run is scheduled only for outcomes that can change the books", () => {
  function scheduling(tx: TestTx) {
    const tasks: (() => Promise<void>)[] = [];
    const postPayouts = vi.fn(async () => {});
    const { send } = harness(tx, { afterIngest: (task) => tasks.push(task), postPayouts });
    return {
      tasks,
      postPayouts,
      outcome: async (body: Buffer) => ((await (await send(inboundRequest(body))).json()) as { status: string }).status,
    };
  }
  const signed = async (options: Parameters<typeof buildPayoutMime>[0], signing: Parameters<typeof signMessage>[2] = {}) =>
    Buffer.from(await signMessage(buildPayoutMime(options), dkimKey, signing));

  test("pending → scheduled once, and the task runs the posting", async () => {
    await withRollback(async (tx) => {
      const { tasks, postPayouts, outcome } = scheduling(tx);
      expect(await outcome(await genuineEmail())).toBe("pending");
      expect(tasks).toHaveLength(1);
      await tasks[0]!();
      expect(postPayouts).toHaveBeenCalledTimes(1);
    });
  });

  test("a conflicting copy (payout_conflict) → scheduled; an identical copy and a replay → not", async () => {
    await withRollback(async (tx) => {
      const { tasks, outcome } = scheduling(tx);
      const payoutId = freshPayoutId();
      const first = await signed({ payoutId });
      expect(await outcome(first)).toBe("pending");
      tasks.length = 0;
      expect(await outcome(first)).toBe("duplicate"); // the same bytes
      expect(await outcome(await signed({ payoutId, date: "Fri, 20 Nov 2026 05:00:00 +0700" }))).toBe("duplicate"); // same values
      expect(tasks).toHaveLength(0);
      expect(await outcome(await signed({ payoutId, destination: [["Account Number", "******9999"], ["Account Name", "Toko Contoh"], ["Bank Name", "BCA"], ["Branch", "KCP Contoh"]] }))).toBe("duplicate");
      expect(tasks).toHaveLength(1);
    });
  });

  test("rejected, parse failure, expired signature and covered payout → not scheduled", async () => {
    await withRollback(async (tx) => {
      const { tasks, outcome } = scheduling(tx);
      const covered = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId: covered, note: "Dicatat manual (uji)" });
      expect(await outcome(junkEmail())).toBe("rejected");
      expect(await outcome(await signed({ payoutId: freshPayoutId(), summary: [["MDR", "Rp 0,00"]] }))).toBe("needs_review");
      const signedAt = new Date(NOW.getTime() - 5 * 60 * 60 * 1000);
      expect(await outcome(await signed({ payoutId: freshPayoutId() }, { signTime: signedAt, expires: new Date(signedAt.getTime() + 2 * 60 * 60 * 1000) }))).toBe("needs_review");
      expect(await outcome(await signed({ payoutId: covered }))).toBe("manual");
      expect(tasks).toHaveLength(0);
    });
  });
});

describe("logging", () => {
  test("the body, subject and names are never logged, on any outcome", async () => {
    await withRollback(async (tx) => {
      const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
      const body = await genuineEmail();
      // The default logger (console), not the test seam.
      const deps: InboundDeps = { db: tx as unknown as Database, hmacKey: HMAC_KEY, now: () => NOW, resolver: stubResolver({ [keyName()]: dkimKey }) };
      await handleMidtransPayoutInbound(inboundRequest(body), deps); // stored
      await handleMidtransPayoutInbound(inboundRequest(body), deps); // duplicate
      await handleMidtransPayoutInbound(inboundRequest(body, { signature: sign(body, 1, "x") }), deps); // 401
      await handleMidtransPayoutInbound(inboundRequest(junkEmail()), deps); // rejected
      await handleMidtransPayoutInbound(inboundRequest(body), { ...deps, resolver: () => new Promise(() => {}), verifyTimeoutMs: 20 }); // 503

      const logged = spies.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(" "))).join("\n");
      expect(logged).toContain("midtrans_payout_inbound");
      for (const forbidden of [BODY_MARKER, "Payout Request", "234.560", "5678", "noreply@", "Toko"]) {
        expect(logged).not.toContain(forbidden);
      }
    });
  });
});
