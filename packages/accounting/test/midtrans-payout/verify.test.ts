import { beforeAll, describe, expect, test } from "vitest";
import { MidtransPayoutTemporaryError, verifyMidtransPayoutEmail, type MidtransPayoutVerifyResult } from "../../src/midtrans-payout/verify";
import {
  buildPayoutMime,
  generateTestKey,
  keyName,
  MIDTRANS_SIGNING_DOMAIN,
  signMessage,
  stubResolver,
  TEST_SELECTOR,
  wrapAsAttachment,
  type MimeOptions,
  type SignOptions,
  type TestKey,
} from "./fixtures";

// §4 of docs/plans/midtrans-payout-email.md: authenticity. Only a valid Midtrans DKIM signature (d= midtrans.com
// or a subdomain of it, on a label boundary) on a message From noreply@midtrans.com, subject "Payout Request",
// dated inside the books, is accepted. A forward-as-attachment is accepted on the attached original's own
// signature. A temporary DNS failure on the Midtrans key is never a verdict: it throws a retryable error.
// Every key is a test key served by a stubbed resolver; nothing touches real DNS.

const NOW = new Date("2026-12-04T03:00:00Z");
const BOOKS_START = "2026-10-01";

let midtransKey: TestKey;
let otherKey: TestKey;

beforeAll(() => {
  midtransKey = generateTestKey();
  otherKey = generateTestKey();
});

function resolverFor(extra: Record<string, TestKey> = {}, failing: Record<string, string> = {}) {
  return stubResolver({ [keyName()]: midtransKey, [keyName("midtrans.com")]: midtransKey, ...extra }, failing);
}

async function signedPayout(mime: MimeOptions = {}, sign: SignOptions = {}, key?: TestKey): Promise<string> {
  return signMessage(buildPayoutMime(mime), key ?? midtransKey, sign);
}

async function verify(raw: string, resolver = resolverFor()): Promise<MidtransPayoutVerifyResult> {
  return verifyMidtransPayoutEmail(Buffer.from(raw), { resolver, now: NOW, booksStart: BOOKS_START });
}

async function rejectReason(raw: string, resolver = resolverFor()): Promise<string> {
  const result = await verify(raw, resolver);
  if (result.kind !== "rejected") throw new Error(`expected rejected, got ${result.kind}`);
  return result.reason;
}

describe("verifyMidtransPayoutEmail: DKIM signing domain", () => {
  test("d=reporting.mp.midtrans.com (Midtrans' real signing domain, R0) passes", async () => {
    const raw = await signedPayout();
    const result = await verify(raw);
    expect(result.kind).toBe("authenticated");
    if (result.kind !== "authenticated") return;
    expect(result.dkimDomain).toBe(MIDTRANS_SIGNING_DOMAIN);
    expect(result.dkimSelector).toBe(TEST_SELECTOR);
    expect(result.wrapped).toBe(false);
    expect(result.message.equals(Buffer.from(raw))).toBe(true);
    expect(result.emailDate.toISOString()).toBe("2026-11-19T21:12:00.000Z");
    expect(result.messageId).toBe("<fake-0001@reporting.mp.midtrans.com>");
    expect(result.email.html).toContain("Payout Summary");
    expect(result.authDetails).toEqual({
      dkim: [{ message: "top", domain: MIDTRANS_SIGNING_DOMAIN, selector: TEST_SELECTOR, result: "pass" }],
      arc: "none",
      wrapped: false,
    });
  });

  test("d=midtrans.com itself passes; the domain compares case-insensitively", async () => {
    const result = await verify(await signedPayout({}, { domain: "MidTrans.COM" }));
    expect(result.kind === "authenticated" && result.dkimDomain).toBe("midtrans.com");
  });

  test.each([["evilmidtrans.com"], ["midtrans.com.evil.test"], ["example.test"], ["google.com"]])(
    "a valid signature from %s is dkim_wrong_domain",
    async (domain) => {
      const raw = await signedPayout({}, { domain }, otherKey);
      expect(await rejectReason(raw, resolverFor({ [keyName(domain)]: otherKey }))).toBe("dkim_wrong_domain");
    },
  );

  test("other signatures neither help nor hurt: a foreign one beside a Midtrans pass", async () => {
    const raw = await signMessage(await signedPayout(), otherKey, { domain: "example.test" });
    const result = await verify(raw, resolverFor({ [keyName("example.test")]: otherKey }));
    expect(result.kind === "authenticated" && result.dkimDomain).toBe(MIDTRANS_SIGNING_DOMAIN);
  });

  test("no signature at all is dkim_missing", async () => {
    expect(await rejectReason(buildPayoutMime())).toBe("dkim_missing");
  });

  test("a changed body is dkim_fail", async () => {
    const raw = (await signedPayout()).replace("Rp&nbsp;234.560,00", "Rp&nbsp;934.560,00");
    expect(await rejectReason(raw)).toBe("dkim_fail");
  });

  test("a key that does not exist (NXDOMAIN) is a definitive dkim_fail", async () => {
    const raw = await signedPayout({}, { selector: "gone" });
    expect(await rejectReason(raw)).toBe("dkim_fail");
  });

  test("a signature with an l= body-length tag is ignored (dkim_body_length_limited)", async () => {
    const raw = await signedPayout({}, { maxBodyLength: 200 });
    expect(await rejectReason(raw)).toBe("dkim_body_length_limited");
  });

  test("rsa-sha1 is not accepted (dkim_weak_algorithm)", async () => {
    expect(await rejectReason(await signedPayout({}, { algorithm: "rsa-sha1" }))).toBe("dkim_weak_algorithm");
  });

  test.each([
    ["date", ["from", "subject", "to", "message-id"]],
    ["subject", ["from", "date", "to"]],
  ])("h= without %s is dkim_headers_unsigned", async (_missing, headerList) => {
    expect(await rejectReason(await signedPayout({}, { headerList }))).toBe("dkim_headers_unsigned");
  });

  test("an acceptable Midtrans signature beside an unacceptable one passes", async () => {
    const raw = await signMessage(await signedPayout({}, { algorithm: "rsa-sha1" }), midtransKey);
    expect((await verify(raw)).kind).toBe("authenticated");
  });
});

describe("verifyMidtransPayoutEmail: temporary DNS failures are retryable, never a verdict", () => {
  test.each([["ESERVFAIL"], ["ETIMEOUT"], ["ECONNREFUSED"]])("%s on the Midtrans key throws MidtransPayoutTemporaryError", async (code) => {
    const raw = await signedPayout();
    const resolver = resolverFor({}, { [keyName()]: code });
    await expect(verify(raw, resolver)).rejects.toBeInstanceOf(MidtransPayoutTemporaryError);
    // The same bytes verify once DNS answers again.
    expect((await verify(raw)).kind).toBe("authenticated");
  });

  test("a temporary failure on a foreign key alone does not hold a definitive verdict back", async () => {
    const raw = await signedPayout({}, { domain: "example.test" }, otherKey);
    expect(await rejectReason(raw, resolverFor({}, { [keyName("example.test")]: "ESERVFAIL" }))).toBe("dkim_wrong_domain");
  });

  test("a temporary failure on a signature that could never pass (l=) is not retried", async () => {
    const raw = await signedPayout({}, { maxBodyLength: 200 });
    expect(await rejectReason(raw, resolverFor({}, { [keyName()]: "ESERVFAIL" }))).toBe("dkim_body_length_limited");
  });

  test("no retry when another Midtrans signature already passes", async () => {
    const raw = await signMessage(await signedPayout(), midtransKey, { selector: "flaky" });
    const result = await verify(raw, resolverFor({}, { [keyName(MIDTRANS_SIGNING_DOMAIN, "flaky")]: "ESERVFAIL" }));
    expect(result.kind).toBe("authenticated");
  });

  test("inside a forward-as-attachment too", async () => {
    const raw = wrapAsAttachment(await signedPayout());
    await expect(verify(raw, resolverFor({}, { [keyName()]: "ETIMEOUT" }))).rejects.toBeInstanceOf(MidtransPayoutTemporaryError);
  });
});

describe("verifyMidtransPayoutEmail: From, Subject, Date", () => {
  test("From must be exactly noreply@midtrans.com (display name ignored, case-insensitive)", async () => {
    expect((await verify(await signedPayout({ from: '"Tim Midtrans" <NoReply@Midtrans.com>' }))).kind).toBe("authenticated");
    expect(await rejectReason(await signedPayout({ from: "Midtrans <billing@midtrans.com>" }))).toBe("from_mismatch");
    expect(await rejectReason(await signedPayout({ from: "noreply@midtrans.com, other@example.test" }))).toBe("from_mismatch");
  });

  test("a second, unsigned From added above the signed one", async () => {
    const raw = await signedPayout();
    expect(await rejectReason(`From: noreply@midtrans.com\r\n${raw}`)).toBe("from_mismatch");
  });

  test("Subject must be exactly Payout Request after unfolding and trimming", async () => {
    expect((await verify(await signedPayout({ subject: "   Payout\r\n Request  " }))).kind).toBe("authenticated");
    expect(await rejectReason(await signedPayout({ subject: "Payout Request (copy)" }))).toBe("subject_mismatch");
    expect(await rejectReason(await signedPayout({ subject: "payout request" }))).toBe("subject_mismatch");
  });

  test("a second, unsigned Subject added above the signed one", async () => {
    const raw = await signedPayout();
    expect(await rejectReason(`Subject: Payout Request\r\n${raw}`)).toBe("subject_mismatch");
  });

  test("Date must parse", async () => {
    expect(await rejectReason(await signedPayout({ date: "sometime in November" }))).toBe("date_invalid");
  });

  test("Date between the books start (Jakarta) and now + 1 day", async () => {
    expect(await rejectReason(await signedPayout({ date: "Wed, 30 Sep 2026 23:59:59 +0700" }))).toBe("date_out_of_range");
    expect((await verify(await signedPayout({ date: "Thu, 1 Oct 2026 00:00:00 +0700" }))).kind).toBe("authenticated");
    expect((await verify(await signedPayout({ date: "Sat, 5 Dec 2026 02:59:00 +0000" }))).kind).toBe("authenticated");
    expect(await rejectReason(await signedPayout({ date: "Sat, 5 Dec 2026 03:01:00 +0000" }))).toBe("date_out_of_range");
  });

  test("a rejection after a passing signature keeps the signing domain for diagnosis", async () => {
    const result = await verify(await signedPayout({ subject: "Payout Report" }));
    expect(result).toMatchObject({ kind: "rejected", reason: "subject_mismatch", dkimDomain: MIDTRANS_SIGNING_DOMAIN, dkimSelector: TEST_SELECTOR });
  });
});

describe("verifyMidtransPayoutEmail: wrapped (forward as attachment) vs inline", () => {
  test("a forward-as-attachment is accepted on the attached original's signature, and the original is the message used", async () => {
    const inner = await signedPayout();
    const result = await verify(wrapAsAttachment(inner));
    expect(result.kind).toBe("authenticated");
    if (result.kind !== "authenticated") return;
    expect(result.wrapped).toBe(true);
    expect(result.message.equals(Buffer.from(inner))).toBe(true);
    expect(result.authDetails.wrapped).toBe(true);
    expect(result.authDetails.dkim).toEqual([
      { message: "top", domain: null, selector: null, result: "none" },
      { message: "attached", domain: MIDTRANS_SIGNING_DOMAIN, selector: TEST_SELECTOR, result: "pass" },
    ]);
  });

  test("the wrapper's own (valid, foreign) signature does not matter", async () => {
    const wrapped = await signMessage(wrapAsAttachment(await signedPayout()), otherKey, { domain: "example.test" });
    const result = await verify(wrapped, resolverFor({ [keyName("example.test")]: otherKey }));
    expect(result.kind === "authenticated" && result.wrapped).toBe(true);
  });

  test("an inline Midtrans message (the Gmail filter forward) is used as it is, top level first", async () => {
    const raw = `Received: from mail.example.test by mx.example.test; Sat, 21 Nov 2026 09:00:00 +0700\r\n${await signedPayout()}`;
    const result = await verify(raw);
    expect(result.kind === "authenticated" && !result.wrapped && result.message.equals(Buffer.from(raw))).toBe(true);
  });

  test("Gmail's normal Forward (a new message from the owner) is rejected", async () => {
    const forwarded = buildPayoutMime({ from: "Pemilik <owner@example.test>", subject: "Fwd: Payout Request" });
    expect(await rejectReason(forwarded)).toBe("dkim_missing");
  });

  test("two attached messages: neither is picked", async () => {
    const inner = await signedPayout();
    const result = await verify(wrapAsAttachment(inner, 2));
    expect(result).toMatchObject({ kind: "rejected", reason: "dkim_missing", wrapped: false });
  });

  test("an attached original that fails gives the attachment's reason", async () => {
    const inner = (await signedPayout()).replace("Rp&nbsp;234.560,00", "Rp&nbsp;934.560,00");
    expect(await rejectReason(wrapAsAttachment(inner))).toBe("dkim_fail");
  });

  test("an attached original from the wrong sender is rejected on the original", async () => {
    const inner = await signedPayout({ subject: "Payout Report" });
    const result = await verify(wrapAsAttachment(inner));
    expect(result).toMatchObject({ kind: "rejected", reason: "subject_mismatch", wrapped: true });
    expect(result.message.equals(Buffer.from(inner))).toBe(true);
  });

  test("a rejected message with nothing picked keeps the top-level bytes", async () => {
    const raw = buildPayoutMime();
    const result = await verify(raw);
    expect(result.kind === "rejected" && result.message.equals(Buffer.from(raw))).toBe(true);
  });
});

describe("verifyMidtransPayoutEmail: input limits", () => {
  test("over 512 KiB is refused before anything is parsed", async () => {
    await expect(verifyMidtransPayoutEmail(Buffer.alloc(524_289, 0x41), { resolver: resolverFor(), now: NOW, booksStart: BOOKS_START })).rejects.toThrow(
      RangeError,
    );
  });
});

describe("verifyMidtransPayoutEmail: review hardening", () => {
  test("a foreign signature's key is never looked up (no DNS toward attacker-chosen domains)", async () => {
    const resolver = resolverFor({ [keyName("example.test")]: otherKey });
    const raw = await signMessage(await signedPayout(), otherKey, { domain: "example.test" });
    expect((await verify(raw, resolver)).kind).toBe("authenticated");
    expect(resolver.lookups.some((lookup) => lookup.includes("example.test"))).toBe(false);
  });

  test("a d= or s= that is not plain DNS syntax (NUL, control characters) is stored as null, never as is", async () => {
    const signed = await signedPayout({}, { domain: "example.test" }, otherKey);
    const raw = signed.replace("d=example.test", "d=mid\u0000trans.com").replace(`s=${TEST_SELECTOR}`, "s=x\u0001y");
    const result = await verify(raw);
    expect(result.kind).toBe("rejected");
    expect(JSON.stringify(result.authDetails)).not.toMatch(/\\u000[01]/);
    expect(result.authDetails.dkim.every((entry) => entry.domain === null || /^[a-z0-9.-]+$/.test(entry.domain))).toBe(true);
  });
});

// §4.3: Midtrans signs with an x= expiry. A signature that verifies but is past x= is re-verified as of its own
// t= (header hash, body hash, current key); only then is the email `authenticated_expired` (dkim_expired),
// which ingest holds for the owner's review. Everything else about the rules is unchanged.
describe("verifyMidtransPayoutEmail: expired signatures (x=)", () => {
  const SIGNED_AT = new Date("2026-11-19T21:12:00Z");
  const EXPIRES_AT = new Date("2026-11-26T21:12:00Z"); // before NOW (2026-12-04)
  const expiredSign: SignOptions = { signTime: SIGNED_AT, expires: EXPIRES_AT };

  test("expired but valid as of t= → authenticated_expired (dkim_expired), with t=/x= kept", async () => {
    const result = await verify(await signedPayout({}, expiredSign));
    expect(result.kind).toBe("authenticated_expired");
    if (result.kind !== "authenticated_expired") return;
    expect(result.code).toBe("dkim_expired");
    expect(result.signedAt.toISOString()).toBe(SIGNED_AT.toISOString());
    expect(result.expiresAt.toISOString()).toBe(EXPIRES_AT.toISOString());
    expect(result.dkimDomain).toBe(MIDTRANS_SIGNING_DOMAIN);
    expect(result.email.html).toContain("Payout Summary");
    expect(result.authDetails.dkim).toEqual([
      {
        message: "top",
        domain: MIDTRANS_SIGNING_DOMAIN,
        selector: TEST_SELECTOR,
        result: "neutral",
        expired: { signed_at: SIGNED_AT.toISOString(), expires_at: EXPIRES_AT.toISOString(), reverified_at_signing: "pass" },
      },
    ]);
  });

  test("an x= still in the future is a plain pass, as before", async () => {
    const result = await verify(await signedPayout({}, { signTime: SIGNED_AT, expires: new Date("2026-12-20T00:00:00Z") }));
    expect(result.kind).toBe("authenticated");
  });

  test("expired with an altered body → dkim_fail", async () => {
    const raw = (await signedPayout({}, expiredSign)).replace("Rp&nbsp;234.560,00", "Rp&nbsp;934.560,00");
    expect(await rejectReason(raw)).toBe("dkim_fail");
  });

  test("expired with an altered signed header → dkim_fail", async () => {
    const raw = (await signedPayout({}, expiredSign)).replace("To: owner@example.test", "To: other@example.test");
    expect(await rejectReason(raw)).toBe("dkim_fail");
  });

  test("expired with a key that no longer exists → dkim_fail", async () => {
    expect(await rejectReason(await signedPayout({}, { ...expiredSign, selector: "gone" }))).toBe("dkim_fail");
  });

  test.each([["evilmidtrans.com"], ["example.test"]])("an expired signature from %s is rejected (dkim_wrong_domain)", async (domain) => {
    const raw = await signedPayout({}, { ...expiredSign, domain }, otherKey);
    expect(await rejectReason(raw, resolverFor({ [keyName(domain)]: otherKey }))).toBe("dkim_wrong_domain");
  });

  test("expired, but another §4.2 rule fails → rejected with that rule", async () => {
    expect(await rejectReason(await signedPayout({ subject: "Payout Requested" }, expiredSign))).toBe("subject_mismatch");
  });

  test("expired and l= / rsa-sha1 / unsigned date stay their own codes", async () => {
    expect(await rejectReason(await signedPayout({}, { ...expiredSign, maxBodyLength: 200 }))).toBe("dkim_body_length_limited");
    expect(await rejectReason(await signedPayout({}, { ...expiredSign, algorithm: "rsa-sha1" }))).toBe("dkim_weak_algorithm");
    expect(await rejectReason(await signedPayout({}, { ...expiredSign, headerList: ["from", "subject", "to"] }))).toBe("dkim_headers_unsigned");
  });

  test("a fresh Midtrans pass wins over an expired one on the same message", async () => {
    const raw = await signMessage(await signedPayout({}, expiredSign), midtransKey);
    expect((await verify(raw)).kind).toBe("authenticated");
  });

  test("forward as attachment of an expired original → authenticated_expired, wrapped", async () => {
    const result = await verify(wrapAsAttachment(await signedPayout({}, expiredSign)));
    expect(result.kind).toBe("authenticated_expired");
    expect(result.kind !== "rejected" && result.wrapped).toBe(true);
  });

  test.each([
    ["a Midtrans d= with another selector", (header: string) => header.replace(`s=${TEST_SELECTOR}`, "s=bogus")],
    ["a foreign d=", (header: string) => header.replace(`d=${MIDTRANS_SIGNING_DOMAIN}`, "d=example.test")],
  ])("a second DKIM-Signature copying b= with %s neither blocks nor replaces the genuine one", async (_label, mutate) => {
    const raw = await signedPayout({}, expiredSign);
    const header = /^DKIM-Signature:[\s\S]*?\r\n(?![ \t])/.exec(raw)?.[0];
    if (!header) throw new Error("no DKIM-Signature header");
    const result = await verify(mutate(header) + raw);
    expect(result.kind).toBe("authenticated_expired");
    expect(result.kind !== "rejected" && result.dkimSelector).toBe(TEST_SELECTOR);
  });

  test("a temporary failure on another Midtrans key beats an expired signature (retry may find a fresh pass)", async () => {
    const wrapped = await signMessage(wrapAsAttachment(await signedPayout({}, expiredSign)), midtransKey, { selector: "flaky" });
    const resolver = resolverFor({}, { [keyName(MIDTRANS_SIGNING_DOMAIN, "flaky")]: "ESERVFAIL" });
    await expect(verify(wrapped, resolver)).rejects.toThrow(MidtransPayoutTemporaryError);
  });

  test("a temporary DNS failure during the re-verification is retryable, never a verdict", async () => {
    const good = resolverFor();
    let calls = 0;
    const flaky = async (name: string, rrtype: string) => {
      calls += 1;
      if (calls > 1) throw Object.assign(new Error("queryTxt ESERVFAIL"), { code: "ESERVFAIL" });
      return good(name, rrtype);
    };
    const raw = await signedPayout({}, expiredSign);
    await expect(verifyMidtransPayoutEmail(Buffer.from(raw), { resolver: flaky, now: NOW, booksStart: BOOKS_START })).rejects.toThrow(MidtransPayoutTemporaryError);
  });
});
