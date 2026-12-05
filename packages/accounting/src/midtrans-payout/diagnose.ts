import "server-only";
import { Resolver } from "node:dns/promises";
import { dkimVerify, type DKIMResult, type DNSResolver } from "mailauth";
import PostalMime, { type Email } from "postal-mime";
import { MIDTRANS_PAYOUT_RAW_MAX_BYTES } from "@ammari/db/schema";
import {
  ACCEPTED_ALGORITHMS,
  DOMAIN_SYNTAX,
  isMidtransDomain,
  MIDTRANS_PAYOUT_DKIM_EXPIRED,
  MAX_SIGNATURES,
  messageRuleFailures,
  MidtransPayoutTemporaryError,
  REQUIRED_SIGNED_HEADERS,
  SELECTOR_SYNTAX,
  verifyMidtransPayoutEmail,
  type MidtransPayoutRejectReason,
  type VerifyOptions,
} from "./verify";

// Owner-only diagnosis of why a real Midtrans email does or does not verify (check script `--diagnose`,
// docs/plans/midtrans-payout-email.md runbook R0). It never changes a verdict and is never used by ingest.
//
// Output is a list of lines built ONLY from safe facts: byte/line-ending counts, DKIM tag values that are
// public DNS-like tokens (d=, s=, a=, c=, presence of l=, the h= header NAMES), mailauth's result and a
// whitelisted reason comment, the key-lookup outcome, and our own §4.2 rule codes. Every printed token is
// checked against a strict syntax or a fixed list and replaced by a placeholder otherwise, so no name,
// account digit, header value or body text can reach the output, whatever the input bytes are.

const DIAGNOSE_RESULTS = new Set(["pass", "fail", "neutral", "policy", "temperror", "temperr", "permerror", "none"]);
const FIXED_COMMENTS = new Set([
  "body hash did not verify",
  "bad signature",
  "no key",
  "weak algorithm",
  "expired",
  "invalid expiration",
  "signature syntax error",
  "From field not signed",
  "unknown key version",
  "unknown key type",
  "invalid public key",
  "inappropriate hash algorithm",
  "inappropriate key algorithm",
  "domain mismatch",
  "message not signed",
  "unknown algorithm",
  "unknown canonicalization",
  "signature missing required tag",
]);
const SAFE_COMMENT_PATTERNS = [/^DNS failure: [A-Z_]{1,32}$/, /^too many signatures, \d{1,4} not verified$/];
const ALGORITHM_SYNTAX = /^[a-z0-9-]{1,32}$/;
const CANON_SYNTAX = /^[a-z]{1,16}(\/[a-z]{1,16})?$/;
const FIELD_NAME_SYNTAX = /^[A-Za-z0-9-]{1,64}$/;
const ERROR_CODE_SYNTAX = /^[A-Z_]{1,32}$/;
const MAX_H_NAMES = 64;
const MAX_LISTED_SIGNATURES = 10;

type KeyLookup = "found" | "NXDOMAIN" | "no TXT record" | "not looked up (not a Midtrans name)" | `error ${string}`;

export interface DiagnoseOptions extends Pick<VerifyOptions, "now" | "booksStart"> {
  /** Test seam: a stubbed DNS resolver. Defaults to real DNS with a bounded timeout. */
  resolver?: DNSResolver;
}

export async function diagnoseMidtransPayoutEmail(raw: Buffer, options: DiagnoseOptions): Promise<string[]> {
  if (raw.length > MIDTRANS_PAYOUT_RAW_MAX_BYTES) {
    throw new RangeError(`Midtrans payout email is ${raw.length} bytes, above the ${MIDTRANS_PAYOUT_RAW_MAX_BYTES}-byte cap`);
  }
  const lines: string[] = [];
  lines.push(...fileFacts(raw));

  // One recording, caching resolver for the diagnosis and for the real verdict below: each key is looked up
  // once, and only for Midtrans DKIM names (the same policy as verify).
  const base = options.resolver ?? defaultResolver();
  const lookups = new Map<string, KeyLookup>();
  const cache = new Map<string, Promise<string[][] | string[]>>();
  const resolver: DNSResolver = (name, rrtype) => {
    const lookup = name.toLowerCase().replace(/\.$/, "");
    const marker = "._domainkey.";
    if (!lookup.includes(marker) || !isMidtransDomain(lookup.slice(lookup.indexOf(marker) + marker.length))) {
      lookups.set(lookup, "not looked up (not a Midtrans name)");
      return Promise.reject(Object.assign(new Error("not a Midtrans DKIM key name"), { code: "ENOTFOUND" }));
    }
    const key = `${rrtype} ${lookup}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = base(name, rrtype);
      cache.set(key, pending);
      pending.then(
        () => lookups.set(lookup, "found"),
        (error: unknown) => lookups.set(lookup, lookupFailure(error)),
      );
    }
    return pending;
  };

  const top = await diagnoseMessage(raw, "top", resolver, lookups, options);
  lines.push(...top.lines);
  const attachments = top.email?.attachments.filter((attachment) => attachment.mimeType === "message/rfc822") ?? [];
  lines.push(`attached message/rfc822 parts: ${attachments.length}`);
  if (attachments.length === 1) {
    const attached = await diagnoseMessage(toBuffer(attachments[0]!.content), "attached", resolver, lookups, options);
    lines.push(...attached.lines);
  }

  // The verdict verify itself gives (it reuses the same lookups).
  try {
    const verified = await verifyMidtransPayoutEmail(raw, { resolver, now: options.now, booksStart: options.booksStart });
    const attachedNote = verified.kind !== "rejected" && verified.wrapped ? " (attached original)" : "";
    lines.push(
      verified.kind === "authenticated"
        ? `verdict: authenticated${attachedNote}`
        : verified.kind === "authenticated_expired"
          ? `verdict: authenticated_expired (${verified.code})${attachedNote}, needs the owner's review`
          : `verdict: rejected (${verified.reason})`,
    );
  } catch (error) {
    lines.push(`verdict: ${error instanceof MidtransPayoutTemporaryError ? "temporary DNS failure (retryable)" : error instanceof RangeError ? "too_large" : "error"}`);
  }
  return lines;
}

// ---------- file ----------

function fileFacts(raw: Buffer): string[] {
  let crlf = 0;
  let bareLf = 0;
  let bareCr = 0;
  for (let i = 0; i < raw.length; i++) {
    const byte = raw[i];
    if (byte === 0x0d) {
      if (raw[i + 1] === 0x0a) {
        crlf++;
        i++;
      } else bareCr++;
    } else if (byte === 0x0a) bareLf++;
  }
  const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  const firstLine = raw.subarray(hasBom ? 3 : 0, Math.min(raw.length, 1000)).toString("latin1").split(/\r?\n|\r/, 1)[0] ?? "";
  const start = /^From /.test(firstLine)
    ? "an mbox \"From \" line (not a header)"
    : /^[!-9;-~]{1,76}:/.test(firstLine)
      ? "a header line"
      : firstLine.length === 0
        ? "an empty line (not a header)"
        : "something other than a header line";
  const separator = headerEnd(raw);
  return [
    `file: ${raw.length} bytes`,
    `line endings: ${crlf} CRLF, ${bareLf} bare LF, ${bareCr} bare CR`,
    `starts with: ${start}${hasBom ? " (after a UTF-8 BOM)" : ""}`,
    `header/body separator: ${separator === null ? "not found" : separator.kind}`,
  ];
}

function headerEnd(raw: Buffer): { kind: "CRLF CRLF" | "LF LF"; index: number } | null {
  const crlf = raw.indexOf("\r\n\r\n");
  const lf = raw.indexOf("\n\n");
  if (crlf === -1 && lf === -1) return null;
  if (lf === -1 || (crlf !== -1 && crlf + 1 <= lf)) return { kind: "CRLF CRLF", index: crlf };
  return { kind: "LF LF", index: lf };
}

// ---------- one message ----------

interface SignatureTags {
  d: string | undefined;
  s: string | undefined;
  a: string | undefined;
  c: string | undefined;
  hasL: boolean;
  /** t= and x= as Unix seconds, when they are plain digits. */
  t: number | null;
  x: number | null;
  h: string[];
  /** b= without whitespace, only to pair the tags with mailauth's result; never printed. */
  b: string;
}

async function diagnoseMessage(
  bytes: Buffer,
  which: "top" | "attached",
  resolver: DNSResolver,
  lookups: Map<string, KeyLookup>,
  options: DiagnoseOptions,
): Promise<{ lines: string[]; email: Email | null }> {
  const lines: string[] = [`[${which} message]`];
  const tags = signatureTags(bytes);
  const dkimResult = await dkimVerify(bytes, { resolver, rejectRsaSha1: true, curTime: options.now, maxSignatures: MAX_SIGNATURES });
  const results = dkimResult.results.filter((result) => result.signingDomain);

  lines.push(`DKIM-Signature fields: ${tags.length}`);
  const used = new Set<DKIMResult>();
  const signatures: Array<{ n: number; tag: SignatureTags; result: DKIMResult | undefined }> = [];
  tags.slice(0, MAX_LISTED_SIGNATURES).forEach((tag, index) => {
    // Paired only by b=: a tag whose b= matches no result shows "<no result>", never another signature's.
    const result = tag.b ? results.find((candidate) => !used.has(candidate) && whitespaceless(candidate.signature) === tag.b) : undefined;
    if (result) used.add(result);
    signatures.push({ n: index + 1, tag, result });
  });
  for (const { n, tag, result } of signatures) {
    lines.push(...signatureLines(n, tag, result, lookups));
    if (result && isExpiredMidtrans(result)) lines.push(`    re-verified as of t=: ${await reverifyLine(bytes, result, resolver)}`);
  }
  for (const result of dkimResult.results.filter((candidate) => !candidate.signingDomain)) {
    lines.push(`  (unsigned result) result=${safeResult(result.status.result)} reason=${safeComment(result.status.comment)}`);
  }

  let email: Email | null = null;
  try {
    email = await PostalMime.parse(bytes, { forceRfc822Attachments: true, attachmentEncoding: "arraybuffer", maxNestingDepth: 50, maxPartCount: 500 });
  } catch {
    email = null;
  }
  const midtrans = results.filter((result) => isMidtransDomain(result.signingDomain!));
  const signatureRules = results.length === 0 ? ["dkim_missing"] : midtrans.length === 0 ? ["dkim_wrong_domain"] : [];
  const rules = [...signatureRules, ...messageRuleFailures(email, dkimResult, options).failures];
  lines.push(`message rules (§4.2): ${rules.length === 0 ? "none failed" : rules.join(", ")}`);
  return { lines, email };
}

function signatureLines(n: number, tag: SignatureTags, result: DKIMResult | undefined, lookups: Map<string, KeyLookup>): string[] {
  const d = safeDomain(tag.d);
  const s = safeSelector(tag.s);
  const keyName = d && s ? `${s.toLowerCase()}._domainkey.${d}` : null;
  const lookup = keyName ? (lookups.get(keyName) ?? "not looked up") : "not looked up (invalid d= or s=)";
  const failures = result ? signatureRuleFailures(tag, result) : [];
  return [
    `  signature ${n}: d=${d ?? "<invalid>"} s=${s ?? "<invalid>"} a=${safeToken(tag.a, ALGORITHM_SYNTAX)} c=${safeToken(tag.c, CANON_SYNTAX)} l=${tag.hasL ? "present" : "absent"}`,
    `    t=${formatTime(tag.t)} x=${formatTime(tag.x)} window=${formatWindow(tag.t, tag.x)}`,
    `    h= names: ${tag.h.length === 0 ? "(none)" : tag.h.slice(0, MAX_H_NAMES).map((name) => (FIELD_NAME_SYNTAX.test(name) ? name.toLowerCase() : "<invalid>")).join(":")}${tag.h.length > MAX_H_NAMES ? ` (+${tag.h.length - MAX_H_NAMES} more)` : ""}`,
    `    mailauth: result=${result ? safeResult(result.status.result) : "<no result>"} reason=${result ? safeComment(result.status.comment) : "-"}`,
    `    key lookup: ${lookup}`,
    `    signature rules (§4.2): ${failures.length === 0 ? "none failed" : failures.join(", ")}`,
  ];
}

/** Every §4.2 rule 2 condition this one signature fails (verify only needs one acceptable signature). */
function signatureRuleFailures(tag: SignatureTags, result: DKIMResult): Array<MidtransPayoutRejectReason | typeof MIDTRANS_PAYOUT_DKIM_EXPIRED> {
  const failures: Array<MidtransPayoutRejectReason | typeof MIDTRANS_PAYOUT_DKIM_EXPIRED> = [];
  if (!isMidtransDomain(result.signingDomain ?? "")) failures.push("dkim_wrong_domain");
  if (result.canonBodyLengthLimited || tag.hasL) failures.push("dkim_body_length_limited");
  const algorithm = result.algo?.toLowerCase();
  if (algorithm === undefined || !ACCEPTED_ALGORITHMS.has(algorithm)) failures.push("dkim_weak_algorithm");
  const signed = new Set(tag.h.map((name) => name.trim().toLowerCase()));
  if (!REQUIRED_SIGNED_HEADERS.every((header) => signed.has(header))) failures.push("dkim_headers_unsigned");
  const status = result.status.result;
  if (isExpiredMidtrans(result)) failures.push(MIDTRANS_PAYOUT_DKIM_EXPIRED);
  else if (status !== "pass" && status !== "temperror" && status !== "temperr") failures.push("dkim_fail");
  return failures;
}

function isExpiredMidtrans(result: DKIMResult): boolean {
  return isMidtransDomain(result.signingDomain ?? "") && result.status.result === "neutral" && result.status.comment === "expired";
}

/** The same signature verified again with mailauth's clock at its own t= (what verify does for §4.3). */
async function reverifyLine(bytes: Buffer, result: DKIMResult, resolver: DNSResolver): Promise<string> {
  const signedAt = result.signTime ? new Date(result.signTime) : null;
  if (!signedAt || Number.isNaN(signedAt.getTime())) return "not possible (no t=)";
  const again = await dkimVerify(bytes, { resolver, rejectRsaSha1: true, curTime: signedAt, maxSignatures: MAX_SIGNATURES });
  const same = again.results.find((candidate) => candidate.id === result.id);
  if (!same) return "signature not found again";
  return `result=${safeResult(same.status.result)} reason=${safeComment(same.status.comment)}`;
}

function unixSeconds(value: string | undefined): number | null {
  const digits = value?.replace(/\s+/g, "");
  return digits && /^\d{1,12}$/.test(digits) ? Number(digits) : null;
}

function formatTime(seconds: number | null): string {
  return seconds === null ? "<absent>" : new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
}

function formatWindow(t: number | null, x: number | null): string {
  if (t === null || x === null) return "-";
  const hours = (x - t) / 3600;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(2)} h (${(hours / 24).toFixed(2)} days)`;
}

/** The tags of each DKIM-Signature field in the header block, in order. */
function signatureTags(bytes: Buffer): SignatureTags[] {
  const end = headerEnd(bytes);
  const header = bytes.subarray(0, end ? end.index : bytes.length).toString("latin1");
  const fields = header.replace(/\r?\n(?=[ \t])/g, "").split(/\r?\n/);
  return fields
    .filter((field) => /^dkim-signature\s*:/i.test(field))
    .map((field) => {
      const tags = new Map<string, string>();
      for (const part of field.slice(field.indexOf(":") + 1).split(";")) {
        const eq = part.indexOf("=");
        if (eq === -1) continue;
        const name = part.slice(0, eq).trim().toLowerCase();
        if (!tags.has(name)) tags.set(name, part.slice(eq + 1).trim());
      }
      const h = tags.get("h");
      return {
        d: tags.get("d"),
        s: tags.get("s"),
        a: tags.get("a")?.toLowerCase(),
        c: tags.get("c")?.toLowerCase().replace(/\s+/g, ""),
        hasL: tags.has("l"),
        t: unixSeconds(tags.get("t")),
        x: unixSeconds(tags.get("x")),
        h: h ? h.split(":").map((name) => name.trim()).filter(Boolean) : [],
        b: whitespaceless(tags.get("b")),
      };
    });
}

// ---------- safe output ----------

function safeDomain(value: string | undefined): string | null {
  const domain = value?.trim().toLowerCase().replace(/\.$/, "");
  return domain && DOMAIN_SYNTAX.test(domain) ? domain : null;
}

function safeSelector(value: string | undefined): string | null {
  const selector = value?.trim();
  return selector && SELECTOR_SYNTAX.test(selector) ? selector : null;
}

function safeToken(value: string | undefined, syntax: RegExp): string {
  if (value === undefined) return "<absent>";
  return syntax.test(value) ? value : "<invalid>";
}

function safeResult(value: unknown): string {
  return typeof value === "string" && DIAGNOSE_RESULTS.has(value) ? value : "<other>";
}

function safeComment(value: unknown): string {
  if (value === undefined || value === false || value === null) return "-";
  if (typeof value === "string" && (FIXED_COMMENTS.has(value) || SAFE_COMMENT_PATTERNS.some((pattern) => pattern.test(value)))) return `"${value}"`;
  return "<other>";
}

function lookupFailure(error: unknown): KeyLookup {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOTFOUND") return "NXDOMAIN";
  if (code === "ENODATA") return "no TXT record";
  return `error ${typeof code === "string" && ERROR_CODE_SYNTAX.test(code) ? code : "<unknown>"}`;
}

function whitespaceless(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, "") : Buffer.isBuffer(value) ? value.toString().replace(/\s+/g, "") : "";
}

function toBuffer(content: ArrayBuffer | Uint8Array | string): Buffer {
  if (typeof content === "string") return Buffer.from(content, "binary");
  return content instanceof Uint8Array ? Buffer.from(content.buffer, content.byteOffset, content.byteLength) : Buffer.from(content);
}

function defaultResolver(): DNSResolver {
  const resolver = new Resolver({ timeout: 4000, tries: 2 });
  return (name, rrtype) => resolver.resolve(name, rrtype) as Promise<string[][] | string[]>;
}
