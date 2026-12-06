// Cloudflare Email Worker "ammari-payout-email" (docs/plans/midtrans-payout-email.md §3.2). Bound to
// payout@in.ammari.id. A Midtrans payout candidate is POSTed (raw bytes + HMAC) to the admin endpoint, which is
// the trust boundary (DKIM is verified there, §4.1). Everything else is forwarded unchanged to the owner's Gmail,
// so Gmail's forwarding-confirmation code reaches the owner (runbook R4).
//
// Delivery outcomes (Cloudflare Email Routing, "Workers API" docs, checked 6 Dec 2026):
//   - `message.setReject(reason)` answers the sending server with a PERMANENT 5xx: it does not retry, and Gmail
//     returns a bounce to the owner's inbox. Used for what a retry can never fix: too large, a forwarding loop,
//     and the endpoint's 400/401/411/413 (bad length/signature/size: a configuration fault to look at).
//   - An error that propagates out of `email()` answers with a TEMPORARY 4xx, so the sending server retries the
//     same delivery on its own schedule (documented: "let the error propagate. Cloudflare returns a temporary
//     4xx SMTP response"). Used for every retryable failure: endpoint 5xx, 429/408/425, 403/404/3xx (a WAF
//     challenge, a deploy or route window), timeout, network error, a
//     failed forward, missing configuration. Nothing is queued here: Midtrans signatures are valid for only 2
//     hours (§4.3), and a delivery that the sender retries after x= is stored by the endpoint as dkim_expired
//     ("Perlu dicek"), never lost. If the sender gives up, Gmail bounces to the owner, who re-sends with
//     "Unggah email (.eml)".
// Logs: envelope sender DOMAIN, rawSize, candidate yes/no, endpoint status, action. Never the body, the subject or
// any address local-part (§3.2 step 6, §9.2).

export const MAX_RAW_BYTES = 524_288;
export const WORKER_HEADER = "X-Ammari-Payout-Worker";
export const FETCH_TIMEOUT_MS = 10_000;
export const RETRY_DELAY_MS = 2_000;

/** The parts of Cloudflare's ForwardableEmailMessage this Worker uses (declared here: no runtime-types package). */
export interface ForwardableEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

export interface Env {
  /** Secret: the HMAC key shared with the admin app's MIDTRANS_PAYOUT_EMAIL_HMAC_KEY (trimmed on both sides). */
  PAYOUT_HMAC_KEY?: string;
  /** Secret: the owner's Gmail, a verified Email Routing destination. */
  OWNER_FORWARD_TO?: string;
  /** Plain var (wrangler.toml): the admin endpoint. */
  INGEST_URL?: string;
}

export interface WorkerDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  log: (line: Record<string, unknown>) => void;
}

const defaultDeps: WorkerDeps = {
  fetch: (input, init) => fetch(input, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => new Date(),
  log: (line) => console.log(JSON.stringify(line)),
};

/** A retryable failure: thrown out of `email()` so Cloudflare answers with a temporary 4xx. */
export class TemporaryDeliveryError extends Error {
  constructor(reason: string) {
    super(`ammari payout email: temporary failure (${reason})`);
    this.name = "TemporaryDeliveryError";
  }
}

export default {
  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    await handleEmail(message, env, defaultDeps);
  },
};

export async function handleEmail(message: ForwardableEmailMessage, env: Env, deps: WorkerDeps = defaultDeps): Promise<void> {
  const base = { senderDomain: domainOf(message.from), rawSize: message.rawSize };
  const log = (fields: Record<string, unknown>) => deps.log({ event: "payout_email_worker", ...base, ...fields });

  const key = env.PAYOUT_HMAC_KEY?.trim();
  const owner = env.OWNER_FORWARD_TO?.trim();
  const url = env.INGEST_URL?.trim();
  if (!key || !owner || !url) {
    log({ action: "temporary_failure", reason: "misconfigured", hasKey: Boolean(key), hasOwner: Boolean(owner), hasUrl: Boolean(url) });
    throw new TemporaryDeliveryError("misconfigured");
  }

  // 1. Size: the body is never read.
  if (message.rawSize > MAX_RAW_BYTES) {
    log({ action: "reject", reason: "too_large" });
    message.setReject("Message too large");
    return;
  }

  // 5. Loop guard (part 1): something this Worker already forwarded came back.
  if (message.headers.has(WORKER_HEADER)) {
    log({ action: "reject", reason: "loop" });
    message.setReject("Forwarding loop detected");
    return;
  }

  // 2. Candidate test: a routing decision only, the endpoint decides authenticity.
  const raw = await readCapped(message.raw, MAX_RAW_BYTES);
  if (raw === null) {
    log({ action: "reject", reason: "too_large" });
    message.setReject("Message too large");
    return;
  }
  const fromMidtrans = isMidtransAddress(message.headers.get("from"));
  const candidate = fromMidtrans || countRfc822Parts(raw) === 1;

  if (!candidate) {
    // Loop guard (part 2): a Midtrans From is always a candidate, so it never reaches this forward; the Gmail
    // filter would send it straight back.
    try {
      await message.forward(owner, new Headers({ [WORKER_HEADER]: "forwarded" }));
    } catch {
      log({ candidate: false, action: "temporary_failure", reason: "forward_failed" });
      throw new TemporaryDeliveryError("forward_failed");
    }
    log({ candidate: false, action: "forwarded" });
    return;
  }

  // 3–4. POST, one retry after 2 s on a network error/timeout or 5xx.
  let outcome = await postOnce(raw, key, url, deps);
  if (outcome.kind === "retry") {
    await deps.sleep(RETRY_DELAY_MS);
    outcome = await postOnce(raw, key, url, deps);
  }
  log({
    candidate: true,
    endpointStatus: outcome.status,
    ...(outcome.kind === "ok" ? { answer: outcome.answer } : {}),
    ...(outcome.kind === "retry" && outcome.errorName ? { errorName: outcome.errorName } : {}),
    action: outcome.kind === "ok" ? "delivered" : outcome.kind === "permanent" ? "reject" : "temporary_failure",
  });
  if (outcome.kind === "ok") return;
  if (outcome.kind === "permanent") {
    message.setReject(`Ammari payout ingest failed: ${outcome.status}`);
    return;
  }
  throw new TemporaryDeliveryError(`endpoint ${outcome.status}`);
}

type PostOutcome =
  /** `answer` is the endpoint's {status} (stored, rejected, duplicate, …), so a rejected email is not logged as
   * if it had been accepted. */
  | { kind: "ok"; status: number; answer: string }
  /** The endpoint refused these bytes for good (400 bad length, 401 bad signature, 411, 413): bounce to the owner. */
  | { kind: "permanent"; status: number }
  /** Worth the one in-Worker retry: network error, timeout, 5xx. */
  | { kind: "retry"; status: number | "network" | "timeout"; errorName?: string }
  /** Retryable by the sender only: 429/408/425, and 403/404/3xx (a WAF challenge, a deploy or route window). */
  | { kind: "temporary"; status: number };

const ENDPOINT_ANSWERS = new Set(["rejected", "needs_review", "pending", "manual", "duplicate"]);

async function postOnce(raw: Uint8Array<ArrayBuffer>, key: string, url: string, deps: WorkerDeps): Promise<PostOutcome> {
  const timestamp = String(Math.floor(deps.now().getTime() / 1000));
  const signature = await sign(raw, timestamp, key);
  let response: Response;
  try {
    response = await deps.fetch(url, {
      method: "POST",
      body: raw,
      headers: { "Content-Type": "message/rfc822", "X-Ammari-Timestamp": timestamp, "X-Ammari-Signature": `v1=${signature}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "manual",
    });
  } catch (error) {
    const name = typeof error === "object" && error !== null && "name" in error && typeof error.name === "string" ? error.name.slice(0, 40) : "unknown";
    return { kind: "retry", status: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", errorName: name };
  }
  const status = response.status;
  if (status >= 200 && status < 300) return { kind: "ok", status, answer: await answerStatus(response) };
  // Error bodies are a generic {error}; not needed, but drained so the connection is released.
  await response.body?.cancel().catch(() => undefined);
  if (status >= 500) return { kind: "retry", status };
  if (status === 400 || status === 401 || status === 411 || status === 413) return { kind: "permanent", status };
  return { kind: "temporary", status };
}

/** The endpoint's {status} answer, one of a fixed set (anything else, or an unreadable body, is "unknown"). */
async function answerStatus(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const status = typeof body === "object" && body !== null && "status" in body ? body.status : undefined;
    return typeof status === "string" && ENDPOINT_ANSWERS.has(status) ? status : "unknown";
  } catch {
    return "unknown";
  }
}

/** hex HMAC-SHA256(key, timestamp + "." + hex SHA-256(body)), as the endpoint recomputes it. */
export async function sign(body: Uint8Array<ArrayBuffer>, timestamp: string, key: string): Promise<string> {
  const encoder = new TextEncoder();
  const digest = toHex(await crypto.subtle.digest("SHA-256", body));
  const hmacKey = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(`${timestamp}.${digest}`)));
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Reads the raw message, or null once it passes `cap` bytes. */
async function readCapped(stream: ReadableStream<Uint8Array>, cap: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** The From header's address is midtrans.com or a subdomain of it (display name and angle brackets ignored). */
export function isMidtransAddress(from: string | null): boolean {
  if (!from) return false;
  const address = (/<([^<>]*)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return address.includes("@") && (domain === "midtrans.com" || domain.endsWith(".midtrans.com"));
}

/** MIME parts declared as message/rfc822 (a "Forward as attachment"). A routing hint only, not a parse. */
export function countRfc822Parts(raw: Uint8Array): number {
  const text = new TextDecoder("latin1").decode(raw);
  return text.match(/^content-type:\s*message\/rfc822\b/gim)?.length ?? 0;
}

function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at + 1).toLowerCase().replace(/[^a-z0-9.-]/g, "").slice(0, 253) : "";
}
