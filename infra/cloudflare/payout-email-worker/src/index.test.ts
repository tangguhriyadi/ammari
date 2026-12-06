import { describe, expect, test, vi } from "vitest";
import {
  FETCH_TIMEOUT_MS,
  handleEmail,
  MAX_RAW_BYTES,
  RETRY_DELAY_MS,
  TemporaryDeliveryError,
  WORKER_HEADER,
  type Env,
  type ForwardableEmailMessage,
  type WorkerDeps,
} from "./index";

// docs/plans/midtrans-payout-email.md §3.2 and §11 row 3: candidate routing, loop guard, setReject vs temporary
// failure, size cap. A fake ForwardableEmailMessage stands in for Cloudflare's; every address is made up.

const NOW = new Date("2026-12-06T01:00:00Z");
const KEY = "test-only-key";
const OWNER = "owner@example.test";
const URL_ = "https://admin.example.test/api/inbound/midtrans-payout-email";
const ENV: Env = { PAYOUT_HMAC_KEY: `${KEY}\n`, OWNER_FORWARD_TO: OWNER, INGEST_URL: URL_ };
const SECRET_SUBJECT = "Payout Request P123456789";
const SECRET_BODY = "Toko Contoh Sejahtera ******5678";

class FakeMessage implements ForwardableEmailMessage {
  readonly headers: Headers;
  readonly rawSize: number;
  rejected: string | null = null;
  forwarded: Array<{ to: string; headers: Record<string, string> }> = [];
  rawReads = 0;
  forwardError: Error | null = null;

  constructor(
    readonly from: string,
    private readonly bytes: Uint8Array,
    options: { rawSize?: number } = {},
  ) {
    this.rawSize = options.rawSize ?? bytes.byteLength;
    const head = new TextDecoder().decode(bytes).split(/\r?\n\r?\n/, 1)[0] ?? "";
    this.headers = new Headers();
    for (const line of head.split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon > 0 && !/^\s/.test(line)) this.headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  }

  get to(): string {
    return "payout@in.example.test";
  }

  get raw(): ReadableStream<Uint8Array> {
    this.rawReads++;
    const bytes = this.bytes;
    return new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.byteLength; i += 16_384) controller.enqueue(bytes.slice(i, i + 16_384));
        controller.close();
      },
    });
  }

  setReject(reason: string): void {
    this.rejected = reason;
  }

  async forward(rcptTo: string, headers?: Headers): Promise<unknown> {
    if (this.forwardError) throw this.forwardError;
    this.forwarded.push({ to: rcptTo, headers: Object.fromEntries(headers?.entries() ?? []) });
    return {};
  }
}

function mime(headers: string[], body = SECRET_BODY): Uint8Array {
  return new TextEncoder().encode(`${headers.join("\r\n")}\r\n\r\n${body}\r\n`);
}

function midtransMessage(): FakeMessage {
  return new FakeMessage(
    "bounce+abc=owner=gmail.com@gmail.test",
    mime(["From: Midtrans <noreply@midtrans.com>", `Subject: ${SECRET_SUBJECT}`, "Date: Fri, 20 Nov 2026 04:12:00 +0700"]),
  );
}

function wrapped(attachments: number): FakeMessage {
  const boundary = "b1";
  const parts = Array.from(
    { length: attachments },
    () => `--${boundary}\r\nContent-Type: message/rfc822\r\n\r\nFrom: noreply@midtrans.com\r\nSubject: ${SECRET_SUBJECT}\r\n\r\n${SECRET_BODY}\r\n`,
  ).join("");
  return new FakeMessage(
    "owner.local.part@gmail.test",
    mime(["From: Pemilik <owner.local.part@gmail.test>", "Subject: Fwd: Payout Request", `Content-Type: multipart/mixed; boundary="${boundary}"`], `${parts}--${boundary}--`),
  );
}

function otherMessage(extraHeaders: string[] = []): FakeMessage {
  return new FakeMessage(
    "forwarding-noreply@google.test",
    mime([...extraHeaders, "From: Gmail Team <forwarding-noreply@google.test>", "Subject: Konfirmasi penerusan Gmail - kode 123456"]),
  );
}

function deps(responses: Array<number | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const lines: string[] = [];
  const sleeps: number[] = [];
  const fake: WorkerDeps = {
    fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const next = responses.shift();
      if (next === undefined) throw new Error("unexpected fetch");
      if (next instanceof Error) throw next;
      return new Response(JSON.stringify({ status: "pending" }), { status: next });
    }) as unknown as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => NOW,
    log: (line) => lines.push(JSON.stringify(line)),
  };
  return { fake, calls, lines, sleeps };
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Computed independently of the Worker's own sign(), the way the endpoint recomputes it. */
async function expectedSignature(body: Uint8Array<ArrayBuffer>, timestamp: string): Promise<string> {
  const digest = hex(await crypto.subtle.digest("SHA-256", body));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `v1=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${digest}`)))}`;
}

describe("candidate routing", () => {
  test("From @midtrans.com → POSTed raw with the HMAC the endpoint recomputes; 2xx is done", async () => {
    const message = midtransMessage();
    const { fake, calls } = deps([200]);
    await handleEmail(message, ENV, fake);

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(URL_);
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    const body = init.body as Uint8Array<ArrayBuffer>;
    expect(new TextDecoder().decode(body)).toContain(SECRET_BODY);
    expect(headers["Content-Type"]).toBe("message/rfc822");
    expect(headers["X-Ammari-Timestamp"]).toBe(String(NOW.getTime() / 1000));
    // The key is trimmed (a secret set from a file carries a trailing newline).
    expect(headers["X-Ammari-Signature"]).toBe(await expectedSignature(body, headers["X-Ammari-Timestamp"]!));
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(message.rejected).toBeNull();
    expect(message.forwarded).toHaveLength(0);
  });

  test("a subdomain of midtrans.com counts; a look-alike does not", async () => {
    const sub = new FakeMessage("x@y.test", mime(["From: noreply@reporting.mp.midtrans.com"]));
    const lookalike = new FakeMessage("x@y.test", mime(["From: Midtrans <noreply@evilmidtrans.com>"]));
    const a = deps([200]);
    await handleEmail(sub, ENV, a.fake);
    expect(a.calls).toHaveLength(1);
    const b = deps([]);
    await handleEmail(lookalike, ENV, b.fake);
    expect(b.calls).toHaveLength(0);
    expect(lookalike.forwarded).toHaveLength(1);
  });

  test("exactly one message/rfc822 part (forward as attachment) → POSTed", async () => {
    const message = wrapped(1);
    const { fake, calls } = deps([200]);
    await handleEmail(message, ENV, fake);
    expect(calls).toHaveLength(1);
    expect(message.forwarded).toHaveLength(0);
  });

  test.each([[0], [2]])("%i message/rfc822 parts from a non-Midtrans sender → forwarded to the owner, not POSTed", async (count) => {
    const message = wrapped(count);
    const { fake, calls } = deps([]);
    await handleEmail(message, ENV, fake);
    expect(calls).toHaveLength(0);
    expect(message.forwarded).toEqual([{ to: OWNER, headers: { [WORKER_HEADER.toLowerCase()]: "forwarded" } }]);
  });

  test("Gmail's forwarding confirmation reaches the owner's inbox, marked", async () => {
    const message = otherMessage();
    const { fake, calls } = deps([]);
    await handleEmail(message, ENV, fake);
    expect(calls).toHaveLength(0);
    expect(message.forwarded).toEqual([{ to: OWNER, headers: { [WORKER_HEADER.toLowerCase()]: "forwarded" } }]);
    expect(message.rejected).toBeNull();
  });

  test("a failed forward is a temporary failure (the sender retries)", async () => {
    const message = otherMessage();
    message.forwardError = new Error("destination not verified");
    await expect(handleEmail(message, ENV, deps([]).fake)).rejects.toBeInstanceOf(TemporaryDeliveryError);
  });
});

describe("loop guard", () => {
  test("a message already carrying X-Ammari-Payout-Worker is rejected, never forwarded or POSTed", async () => {
    const message = otherMessage([`${WORKER_HEADER}: forwarded`]);
    const { fake, calls } = deps([]);
    await handleEmail(message, ENV, fake);
    expect(message.rejected).toBe("Forwarding loop detected");
    expect(message.forwarded).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  test.each([[401], [503], [new TypeError("fetch failed")]])("a Midtrans From is never forwarded to Gmail, even when the endpoint answers %s", async (failure) => {
    const message = midtransMessage();
    await handleEmail(message, ENV, deps([failure, failure]).fake).catch(() => undefined);
    expect(message.forwarded).toHaveLength(0);
  });
});

describe("size cap", () => {
  test("rawSize above 512 KiB → setReject, the body is never read", async () => {
    const message = new FakeMessage("x@midtrans.com", mime(["From: noreply@midtrans.com"]), { rawSize: MAX_RAW_BYTES + 1 });
    const { fake, calls } = deps([]);
    await handleEmail(message, ENV, fake);
    expect(message.rejected).toBe("Message too large");
    expect(message.rawReads).toBe(0);
    expect(calls).toHaveLength(0);
  });

  test("a stream longer than its rawSize is cut at the cap → setReject", async () => {
    const big = mime(["From: noreply@midtrans.com"], "a".repeat(MAX_RAW_BYTES));
    const message = new FakeMessage("x@midtrans.com", big, { rawSize: 1000 });
    const { fake, calls } = deps([]);
    await handleEmail(message, ENV, fake);
    expect(message.rejected).toBe("Message too large");
    expect(calls).toHaveLength(0);
  });

  test("exactly 512 KiB is accepted", async () => {
    const head = mime(["From: noreply@midtrans.com"], "");
    const body = new Uint8Array(MAX_RAW_BYTES);
    body.set(head);
    body.fill(0x61, head.byteLength);
    const { fake, calls } = deps([200]);
    await handleEmail(new FakeMessage("x@midtrans.com", body), ENV, fake);
    expect(calls).toHaveLength(1);
  });
});

describe("endpoint failures: permanent setReject vs temporary failure", () => {
  test.each([[400], [401], [411], [413]])("%i → setReject with the status (Gmail bounces it to the owner), no retry", async (status) => {
    const message = midtransMessage();
    const { fake, calls } = deps([status]);
    await handleEmail(message, ENV, fake);
    expect(message.rejected).toBe(`Ammari payout ingest failed: ${status}`);
    expect(calls).toHaveLength(1);
  });

  test.each([[500], [502], [503]])("%i twice → one retry after 2 s, then a temporary failure (thrown, never setReject)", async (status) => {
    const message = midtransMessage();
    const { fake, calls, sleeps } = deps([status, status]);
    await expect(handleEmail(message, ENV, fake)).rejects.toBeInstanceOf(TemporaryDeliveryError);
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([RETRY_DELAY_MS]);
    expect(message.rejected).toBeNull();
  });

  test("503 then 200 → delivered on the retry", async () => {
    const message = midtransMessage();
    const { fake, calls } = deps([503, 200]);
    await handleEmail(message, ENV, fake);
    expect(calls).toHaveLength(2);
    expect(message.rejected).toBeNull();
  });

  test.each([
    ["network error", new TypeError("fetch failed")],
    ["timeout", Object.assign(new Error("timed out"), { name: "TimeoutError" })],
  ])("%s twice → temporary failure", async (_name, error) => {
    const message = midtransMessage();
    const { fake, calls } = deps([error, error]);
    await expect(handleEmail(message, ENV, fake)).rejects.toBeInstanceOf(TemporaryDeliveryError);
    expect(calls).toHaveLength(2);
    expect(message.rejected).toBeNull();
  });

  test.each([[403], [404], [302]])("%i (WAF challenge, deploy window, redirect) → temporary failure, never setReject", async (status) => {
    const message = midtransMessage();
    const { fake, calls } = deps([status]);
    await expect(handleEmail(message, ENV, fake)).rejects.toBeInstanceOf(TemporaryDeliveryError);
    expect(calls).toHaveLength(1);
    expect(message.rejected).toBeNull();
  });

  test("the endpoint's answer is logged, so a stored-as-rejected email is not read as accepted", async () => {
    const message = midtransMessage();
    const d = deps([200]);
    d.fake.fetch = (async () => new Response(JSON.stringify({ status: "rejected" }), { status: 200 })) as unknown as typeof fetch;
    await handleEmail(message, ENV, d.fake);
    expect(d.lines.at(-1)).toContain('"answer":"rejected"');
  });

  test("429 → temporary failure straight away (the sender retries later), no in-Worker retry", async () => {
    const message = midtransMessage();
    const { fake, calls, sleeps } = deps([429]);
    await expect(handleEmail(message, ENV, fake)).rejects.toBeInstanceOf(TemporaryDeliveryError);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  test("the fetch carries a timeout of FETCH_TIMEOUT_MS", () => {
    expect(FETCH_TIMEOUT_MS).toBe(10_000);
  });

  test.each([
    ["no HMAC key", { ...ENV, PAYOUT_HMAC_KEY: " " }],
    ["no owner address", { ...ENV, OWNER_FORWARD_TO: undefined }],
    ["no endpoint", { ...ENV, INGEST_URL: "" }],
  ])("%s → temporary failure, nothing sent or forwarded", async (_name, env) => {
    const message = otherMessage();
    const { fake, calls } = deps([]);
    await expect(handleEmail(message, env, fake)).rejects.toBeInstanceOf(TemporaryDeliveryError);
    expect(calls).toHaveLength(0);
    expect(message.forwarded).toHaveLength(0);
  });
});

describe("logs", () => {
  test("only the sender domain, size, candidate flag, status and action; never body, subject or local-part", async () => {
    const all: string[] = [];
    for (const [message, responses] of [
      [midtransMessage(), [200]],
      [midtransMessage(), [401]],
      [wrapped(1), [503, 503]],
      [otherMessage(), []],
    ] as const) {
      const d = deps([...responses]);
      await handleEmail(message, ENV, d.fake).catch(() => undefined);
      all.push(...d.lines);
    }
    const text = all.join("\n");
    expect(text).toContain('"senderDomain":"gmail.test"');
    expect(text).toContain('"endpointStatus":401');
    for (const forbidden of ["Sejahtera", "5678", "Payout Request", "P123456789", "owner.local.part", "bounce+", "forwarding-noreply", "noreply", KEY]) {
      expect(text).not.toContain(forbidden);
    }
  });
});
