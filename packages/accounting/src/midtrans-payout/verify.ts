import "server-only";
import { Resolver } from "node:dns/promises";
import { arc, dkimVerify, type DKIMResult, type DKIMVerifyResult, type DNSResolver } from "mailauth";
import PostalMime, { type Email } from "postal-mime";
import { MIDTRANS_PAYOUT_RAW_MAX_BYTES } from "@ammari/db/schema";

// Authenticity of a Midtrans "Payout Request" email (docs/plans/midtrans-payout-email.md §4, D-28). The admin
// app is the trust boundary (§4.1): only Midtrans' own DKIM signature can make an email postable, whatever the
// Worker or an uploader claims. Rules (§4.2), all must hold, otherwise `rejected` with a reason code:
//   1. pick the message: the top-level one if it carries an acceptable Midtrans signature, else the one
//      attached `message/rfc822` part ("Forward as attachment") if *it* does;
//   2. DKIM: a `pass` with d= midtrans.com or a subdomain of it (label boundary, case-insensitive), no l= tag,
//      not rsa-sha1, h= covering from, subject and date. Any other signature is ignored;
//   3. exactly one From, `noreply@midtrans.com`;  4. exactly one Subject, `Payout Request`;
//   5. exactly one Date, between the books start (Jakarta) and now + 1 day.
// A temporary DNS failure on a Midtrans key lookup (SERVFAIL, timeout) is not a verdict: it throws
// MidtransPayoutTemporaryError and nothing is stored, so the same bytes can be sent again (§3.2 step 4).
// ARC is recorded for diagnosis only and never trusted (§4.2 "Forwarding and ARC").

export const MIDTRANS_FROM_ADDRESS = "noreply@midtrans.com";
export const MIDTRANS_PAYOUT_SUBJECT = "Payout Request";
const MIDTRANS_DOMAIN = "midtrans.com";
export const ACCEPTED_ALGORITHMS: ReadonlySet<string> = new Set(["rsa-sha256", "ed25519-sha256"]);
export const REQUIRED_SIGNED_HEADERS = ["from", "subject", "date"] as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DETAIL_SIGNATURES = 10;
const MAX_DOMAIN_LENGTH = 253;
/** DKIM-Signature fields verified per message (mailauth's default is 20). */
export const MAX_SIGNATURES = 10;
export const DOMAIN_SYNTAX = /^[a-z0-9.-]{1,253}$/;
export const SELECTOR_SYNTAX = /^[A-Za-z0-9._-]{1,63}$/;
const MIME_LIMIT_ERRORS = new Set(["EMAXNESTINGDEPTH", "EMAXHEADERSIZE", "EMAXPARTCOUNT", "EMAXFORWARDEDADDRESSES"]);
const MAX_MESSAGE_ID_LENGTH = 998;

export const MIDTRANS_PAYOUT_REJECT_REASONS = [
  "dkim_missing",
  "dkim_fail",
  "dkim_wrong_domain",
  "dkim_headers_unsigned",
  "dkim_body_length_limited",
  "dkim_weak_algorithm",
  "from_mismatch",
  "subject_mismatch",
  "date_invalid",
  "date_out_of_range",
  "mime_invalid",
] as const;
export type MidtransPayoutRejectReason = (typeof MIDTRANS_PAYOUT_REJECT_REASONS)[number];

/** A temporary DNS failure while fetching a Midtrans DKIM key. Never stored: the caller answers with a
 * retryable error (the Worker then bounces the mail to the owner, who re-sends it). */
export class MidtransPayoutTemporaryError extends Error {
  readonly code = "dkim_temporary_failure";
  readonly retryable = true;
  constructor() {
    super("Temporary DNS failure while verifying the Midtrans DKIM signature; retry later");
    this.name = "MidtransPayoutTemporaryError";
  }
}

/** The allowlisted auth_details (§7, §9.2): per signature only the domain, selector and result, plus, for an
 * expired Midtrans signature, its t=/x= times and the result of re-verifying it as of t= (§4.3). */
export interface MidtransPayoutAuthDetails {
  dkim: Array<{
    message: "top" | "attached";
    domain: string | null;
    selector: string | null;
    result: string;
    expired?: { signed_at: string; expires_at: string | null; reverified_at_signing: "pass" | "fail" };
  }>;
  arc: string;
  wrapped: boolean;
}

/** The verdict code of an email whose Midtrans signature verifies but has passed its x= expiry (§4.3). */
export const MIDTRANS_PAYOUT_DKIM_EXPIRED = "dkim_expired";

interface MidtransPayoutAuthenticated {
  /** The message used (§4.2): the top-level bytes, or the attached original's. Its SHA-256 is raw_sha256. */
  message: Buffer;
  wrapped: boolean;
  email: Email;
  emailDate: Date;
  messageId: string | null;
  dkimDomain: string;
  dkimSelector: string;
  authDetails: MidtransPayoutAuthDetails;
}

export type MidtransPayoutVerifyResult =
  | ({ kind: "authenticated" } & MidtransPayoutAuthenticated)
  /** Every §4.2 rule holds except that the only acceptable Midtrans signature is past its x= expiry, and it
   * re-verifies (header hash, body hash, current key) as of its own t= (§4.3). Never posted without the
   * owner's review: ingest stores it as needs_review / dkim_expired. */
  | ({ kind: "authenticated_expired"; code: typeof MIDTRANS_PAYOUT_DKIM_EXPIRED; signedAt: Date; expiresAt: Date } & MidtransPayoutAuthenticated)
  | {
      kind: "rejected";
      reason: MidtransPayoutRejectReason;
      /** The attached original when it passed DKIM but failed a later rule, otherwise the top-level bytes. */
      message: Buffer;
      wrapped: boolean;
      dkimDomain: string | null;
      dkimSelector: string | null;
      authDetails: MidtransPayoutAuthDetails;
    };

export interface VerifyOptions {
  /** DNS TXT resolver for DKIM keys; tests pass a stub. Defaults to a resolver with a bounded timeout. */
  resolver?: DNSResolver;
  now: Date;
  /** accounting_books.books_start, "YYYY-MM-DD" (a Jakarta date). */
  booksStart: string;
}

// The default: node's resolver with a bounded timeout, so a DNS server that never answers becomes ETIMEOUT
// (a temporary failure, retryable) instead of holding the request open.
let defaultResolver: DNSResolver | undefined;
function getDefaultResolver(): DNSResolver {
  if (!defaultResolver) {
    const resolver = new Resolver({ timeout: 4000, tries: 2 });
    defaultResolver = (name, rrtype) => resolver.resolve(name, rrtype) as Promise<string[][] | string[]>;
  }
  return defaultResolver;
}

export async function verifyMidtransPayoutEmail(raw: Buffer, options: VerifyOptions): Promise<MidtransPayoutVerifyResult> {
  if (raw.length > MIDTRANS_PAYOUT_RAW_MAX_BYTES) {
    throw new RangeError(`Midtrans payout email is ${raw.length} bytes, above the ${MIDTRANS_PAYOUT_RAW_MAX_BYTES}-byte cap`);
  }
  const baseResolver = options.resolver ?? getDefaultResolver();
  // DKIM keys are only ever fetched for Midtrans names: a foreign signature can never pass anyway, so its key
  // is not looked up (no DNS queries toward attacker-chosen name servers, no waiting on their timeouts). It
  // reads as "no key" (neutral), and the signature still counts as foreign (dkim_wrong_domain).
  const resolver: DNSResolver = (name, rrtype) => {
    const lookup = name.toLowerCase().replace(/\.$/, "");
    if (lookup.includes("._domainkey.") && isMidtransDomain(lookup.slice(lookup.indexOf("._domainkey.") + "._domainkey.".length))) {
      return baseResolver(name, rrtype);
    }
    return Promise.reject(Object.assign(new Error("not a Midtrans DKIM key name"), { code: "ENOTFOUND" }));
  };
  const details: MidtransPayoutAuthDetails = { dkim: [], arc: "none", wrapped: false };

  const top = await inspect(raw, "top", resolver, options.now, details);
  details.arc = await arcResult(top, baseResolver);

  let picked: Inspected | null = top.dkim.kind === "pass" ? top : null;
  let attached: Inspected | null = null;
  if (!picked && top.email) {
    const originals = top.email.attachments.filter((attachment) => attachment.mimeType === "message/rfc822");
    if (originals.length === 1) {
      attached = await inspect(toBuffer(originals[0]!.content), "attached", resolver, options.now, details);
      if (attached.dkim.kind === "pass") picked = attached;
    }
  }

  // A temporary failure on a Midtrans key that could have passed means there is no verdict yet: a retry may
  // find a fresh pass, which always wins over an expired signature.
  if (!picked && (top.dkim.kind === "temporary" || attached?.dkim.kind === "temporary")) throw new MidtransPayoutTemporaryError();

  // §4.3: no fresh pass, but an otherwise acceptable Midtrans signature that is only past its x= expiry. It
  // counts only if it verifies again, cryptographically, as of its own t= (top-level first, then the attached
  // original). A failed re-verification is dkim_fail.
  // Every expired Midtrans signature of a message is tried, in order; the first that re-verifies is used.
  let expired: ExpiredSignature | null = null;
  if (!picked) {
    for (const candidate of [top, attached]) {
      if (candidate?.dkim.kind !== "expired") continue;
      for (const signature of candidate.dkim.signatures) {
        const ok = await reverifiedAtSigning(candidate, signature, resolver);
        const entry = candidate.detailEntries.get(signatureKey(signature));
        if (entry) {
          entry.expired = { signed_at: signature.signedAt.toISOString(), expires_at: signature.expiresAt.toISOString(), reverified_at_signing: ok ? "pass" : "fail" };
        }
        if (ok) {
          expired = signature;
          break;
        }
      }
      if (expired) {
        picked = candidate;
        break;
      }
      candidate.dkim = { kind: "reject", reason: "dkim_fail" };
    }
  }

  if (!picked) {
    const reason = (attached ?? top).dkim;
    return {
      kind: "rejected",
      reason: reason.kind === "reject" ? reason.reason : "dkim_fail",
      message: raw,
      wrapped: false,
      dkimDomain: null,
      dkimSelector: null,
      authDetails: details,
    };
  }

  const wrapped = picked === attached;
  details.wrapped = wrapped;
  // A fresh pass, or the expired signature that re-verified (picked.dkim is still its "expired" verdict).
  const pass: { domain: string; selector: string } = expired ?? (picked.dkim as Extract<DkimVerdict, { kind: "pass" }>);
  const reject = (reason: MidtransPayoutRejectReason): MidtransPayoutVerifyResult => ({
    kind: "rejected",
    reason,
    message: picked.bytes,
    wrapped,
    dkimDomain: pass.domain,
    dkimSelector: pass.selector,
    authDetails: details,
  });

  const email = picked.email;
  const rules = messageRuleFailures(email, picked.dkimResult, options);
  if (!email || rules.failures.length > 0) return reject(rules.failures[0] ?? "mime_invalid");
  const dateMs = rules.dateMs;

  // Postgres text cannot hold NUL; a Message-ID with control characters is simply not kept.
  const messageId = email.messageId && email.messageId.length <= MAX_MESSAGE_ID_LENGTH && !/[\u0000-\u001f\u007f]/.test(email.messageId) ? email.messageId : null;
  const authenticated: MidtransPayoutAuthenticated = {
    message: picked.bytes,
    wrapped,
    email,
    emailDate: new Date(dateMs),
    messageId,
    dkimDomain: pass.domain,
    dkimSelector: pass.selector,
    authDetails: details,
  };
  if (expired) {
    return { kind: "authenticated_expired", code: MIDTRANS_PAYOUT_DKIM_EXPIRED, signedAt: expired.signedAt, expiresAt: expired.expiresAt, ...authenticated };
  }
  return { kind: "authenticated", ...authenticated };
}

/** Verifies the message again with mailauth's clock set to the signature's own t=, and requires that same
 * signature to pass every §4.2 signature rule: header hash, body hash and the key in DNS today. "The same"
 * is its b= hash AND its d=, s=, t= and x=, so a second header copying b= (with another d=/s=) can neither
 * stand in for it nor hide it. A temporary DNS failure on the same signature is still no verdict. */
async function reverifiedAtSigning(inspected: Inspected, signature: ExpiredSignature, resolver: DNSResolver): Promise<boolean> {
  const again = await dkimVerify(inspected.bytes, { resolver, rejectRsaSha1: true, curTime: signature.signedAt, maxSignatures: MAX_SIGNATURES });
  const key = signatureKey(signature);
  for (const result of again.results) {
    if (resultKey(result) !== key) continue;
    if (result.signTime !== signature.signedAt.toISOString() || result.expiresAfter !== signature.expiresAt.toISOString()) continue;
    const reverdict = signatureVerdict(result);
    if (reverdict.kind === "temporary") throw new MidtransPayoutTemporaryError();
    if (reverdict.kind === "pass") return true;
  }
  return false;
}

function signatureKey(signature: { id: string; domain: string; selector: string }): string {
  return `${signature.id}|${signature.domain}|${signature.selector}`;
}

/** The signatureKey of a mailauth result, or null when its id/d=/s= are not usable. */
function resultKey(result: DKIMResult): string | null {
  const domain = cleanDomain(result.signingDomain);
  const selector = cleanSelector(result.selector);
  return typeof result.id === "string" && domain !== null && selector !== null ? signatureKey({ id: result.id, domain, selector }) : null;
}

/** §4.2 rules 3–5 on one message, every one that fails, in rule order (verify rejects on the first; the
 * owner's diagnose lists them all). `dateMs` is NaN when the Date is invalid. */
export function messageRuleFailures(
  email: Email | null,
  dkimResult: DKIMVerifyResult,
  options: Pick<VerifyOptions, "now" | "booksStart">,
): { failures: MidtransPayoutRejectReason[]; dateMs: number } {
  const failures: MidtransPayoutRejectReason[] = [];
  if (!email) failures.push("mime_invalid");

  // 3. From: exactly one From field holding exactly one address (display name ignored).
  const from = dkimResult.headerFrom;
  if (dkimResult.fromFields !== 1 || from.length !== 1 || from[0]!.toLowerCase() !== MIDTRANS_FROM_ADDRESS) failures.push("from_mismatch");
  if (!email) return { failures, dateMs: Number.NaN };

  // 4. Subject: exactly one field (a second, unsigned one would be what a mail client shows).
  const subjects = email.headers.filter((header) => header.key === "subject");
  if (subjects.length !== 1 || email.subject?.trim() !== MIDTRANS_PAYOUT_SUBJECT) failures.push("subject_mismatch");

  // 5. Date.
  const dates = email.headers.filter((header) => header.key === "date");
  const dateMs = dates.length === 1 && email.date ? Date.parse(email.date) : Number.NaN;
  const booksStartMs = Date.parse(`${options.booksStart}T00:00:00+07:00`);
  if (Number.isNaN(booksStartMs)) throw new Error(`booksStart is not a calendar date: ${JSON.stringify(options.booksStart)}`);
  if (Number.isNaN(dateMs)) failures.push("date_invalid");
  else if (dateMs < booksStartMs || dateMs > options.now.getTime() + DAY_MS) failures.push("date_out_of_range");
  return { failures, dateMs };
}

// ---------- one message ----------

interface ExpiredSignature {
  domain: string;
  selector: string;
  /** mailauth's result id (a hash of b=). */
  id: string;
  signedAt: Date;
  expiresAt: Date;
}

type DkimVerdict =
  | { kind: "pass"; domain: string; selector: string }
  /** Valid except for x= < now (mailauth's "expired"); each still to be re-verified as of its t= (§4.3). */
  | { kind: "expired"; signatures: ExpiredSignature[] }
  | { kind: "temporary" }
  | { kind: "reject"; reason: MidtransPayoutRejectReason };

interface Inspected {
  bytes: Buffer;
  dkimResult: DKIMVerifyResult;
  dkim: DkimVerdict;
  /** null when the MIME structure could not be parsed. */
  email: Email | null;
  hasArc: boolean;
  /** The auth_details entry of each listed signature, by mailauth's result id (the hash of b=). */
  detailEntries: Map<string, MidtransPayoutAuthDetails["dkim"][number]>;
}

async function inspect(
  bytes: Buffer,
  which: "top" | "attached",
  resolver: DNSResolver,
  now: Date,
  details: MidtransPayoutAuthDetails,
): Promise<Inspected> {
  const dkimResult = await dkimVerify(bytes, { resolver, rejectRsaSha1: true, curTime: now, maxSignatures: MAX_SIGNATURES });
  const detailEntries = new Map<string, MidtransPayoutAuthDetails["dkim"][number]>();
  for (const result of dkimResult.results.slice(0, MAX_DETAIL_SIGNATURES)) {
    const entry = {
      message: which,
      domain: cleanDomain(result.signingDomain),
      selector: cleanSelector(result.selector),
      result: result.status.result,
    };
    details.dkim.push(entry);
    const key = resultKey(result);
    if (key !== null && !detailEntries.has(key)) detailEntries.set(key, entry);
  }
  let email: Email | null;
  try {
    // Attached messages stay attachments (their bytes are needed whole), never inlined into the text.
    email = await PostalMime.parse(bytes, { forceRfc822Attachments: true, attachmentEncoding: "arraybuffer", maxNestingDepth: 50, maxPartCount: 500 });
  } catch (error) {
    // A structure the MIME parser refuses by one of its limits (nesting, part count, header size) is a property
    // of these bytes: re-sending them can never succeed, so it is a definitive rejection. Anything else (a
    // parser bug, an invalid option) is not a verdict about the email and propagates.
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code !== "string" || !MIME_LIMIT_ERRORS.has(code)) throw error;
    email = null;
  }
  const hasArc = email?.headers.some((header) => header.key === "arc-seal") ?? false;
  return { bytes, dkimResult, dkim: dkimVerdict(dkimResult.results), email, hasArc, detailEntries };
}

/** d= midtrans.com, or a subdomain of it on a label boundary (so evilmidtrans.com and midtrans.com.evil.test
 * are foreign). */
export function isMidtransDomain(domain: string): boolean {
  const d = domain.toLowerCase().replace(/\.$/, "");
  return d === MIDTRANS_DOMAIN || d.endsWith(`.${MIDTRANS_DOMAIN}`);
}

const REASON_PRIORITY: readonly MidtransPayoutRejectReason[] = ["dkim_headers_unsigned", "dkim_body_length_limited", "dkim_weak_algorithm", "dkim_fail"];

function dkimVerdict(results: readonly DKIMResult[]): DkimVerdict {
  const signed = results.filter((result) => result.signingDomain);
  if (signed.length === 0) return { kind: "reject", reason: "dkim_missing" };
  const midtrans = signed.filter((result) => isMidtransDomain(result.signingDomain!));
  if (midtrans.length === 0) return { kind: "reject", reason: "dkim_wrong_domain" };

  const verdicts = midtrans.map(signatureVerdict);
  const pass = verdicts.find((verdict) => verdict.kind === "pass");
  if (pass) return pass;
  if (verdicts.some((verdict) => verdict.kind === "temporary")) return { kind: "temporary" };
  const expired = verdicts.flatMap((verdict) => (verdict.kind === "expired" ? verdict.signatures : []));
  if (expired.length > 0) return { kind: "expired", signatures: expired };
  const reasons = verdicts.flatMap((verdict) => (verdict.kind === "reject" ? [verdict.reason] : []));
  return { kind: "reject", reason: REASON_PRIORITY.find((reason) => reasons.includes(reason)) ?? "dkim_fail" };
}

function signatureVerdict(result: DKIMResult): DkimVerdict {
  // Unacceptable whatever DNS says, so never worth a retry.
  if (result.canonBodyLengthLimited) return { kind: "reject", reason: "dkim_body_length_limited" };
  const algorithm = result.algo?.toLowerCase();
  if (algorithm !== undefined && !ACCEPTED_ALGORITHMS.has(algorithm)) return { kind: "reject", reason: "dkim_weak_algorithm" };

  const status = result.status.result;
  // mailauth sets "expired" only after the signature verified (x= < its clock); anything else non-pass fails.
  const expired = status === "neutral" && result.status.comment === "expired";
  if (status !== "pass" && status !== "temperror" && status !== "temperr" && !expired) return { kind: "reject", reason: "dkim_fail" };
  const signed = new Set(
    (result.signingHeaders?.keys ?? "")
      .split(":")
      .map((key) => key.trim().toLowerCase())
      .filter(Boolean),
  );
  if (!REQUIRED_SIGNED_HEADERS.every((header) => signed.has(header))) return { kind: "reject", reason: "dkim_headers_unsigned" };
  if (status !== "pass" && !expired) return { kind: "temporary" };
  const domain = cleanDomain(result.signingDomain);
  const selector = cleanSelector(result.selector);
  if (algorithm === undefined || domain === null || selector === null) return { kind: "reject", reason: "dkim_fail" };
  if (expired) {
    const signedAt = result.signTime ? new Date(result.signTime) : null;
    const expiresAt = result.expiresAfter ? new Date(result.expiresAfter) : null;
    // x= before t= is an invalid signature (RFC 6376 §3.5), not an expired one, whatever mailauth's lenient
    // mode reports (it overwrites "invalid expiration" with "expired").
    if (
      !signedAt ||
      Number.isNaN(signedAt.getTime()) ||
      !expiresAt ||
      Number.isNaN(expiresAt.getTime()) ||
      expiresAt.getTime() < signedAt.getTime() ||
      typeof result.id !== "string"
    ) {
      return { kind: "reject", reason: "dkim_fail" };
    }
    return { kind: "expired", signatures: [{ domain, selector, id: result.id, signedAt, expiresAt }] };
  }
  return { kind: "pass", domain, selector };
}

/** The ARC chain result of the top-level message, for diagnosis only. Its failure never affects the
 * verdict (ARC is not trusted), so an error is recorded as "error" rather than raised. */
async function arcResult(top: Inspected, resolver: DNSResolver): Promise<string> {
  const data = top.dkimResult.arc;
  if (!top.hasArc || !data) return "none";
  try {
    return (await arc(data, { resolver })).status.result;
  } catch {
    return "error";
  }
}

function toBuffer(content: ArrayBuffer | Uint8Array | string): Buffer {
  if (typeof content === "string") return Buffer.from(content, "binary");
  return content instanceof Uint8Array ? Buffer.from(content.buffer, content.byteOffset, content.byteLength) : Buffer.from(content);
}

/** A d= value as stored (lowercase, no trailing dot), or null when it is not plain DNS syntax: the value is
 * attacker-chosen and Postgres text/jsonb cannot hold NUL. */
function cleanDomain(value: string | undefined): string | null {
  const domain = value?.toLowerCase().replace(/\.$/, "");
  return domain && domain.length <= MAX_DOMAIN_LENGTH && DOMAIN_SYNTAX.test(domain) ? domain : null;
}

function cleanSelector(value: string | undefined): string | null {
  return value && SELECTOR_SYNTAX.test(value) ? value : null;
}
