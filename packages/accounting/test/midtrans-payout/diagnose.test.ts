import { beforeAll, describe, expect, test } from "vitest";
import { diagnoseMidtransPayoutEmail } from "../../src/midtrans-payout/diagnose";
import {
  buildPayoutMime,
  DEFAULT_DESTINATION,
  FAKE_PAYOUT_ID,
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

// The owner's `--diagnose` output (runbook R0): only safe facts, never a name, account digit, header value or
// body text. Every key is a test key served by a stubbed resolver; nothing touches real DNS.

const NOW = new Date("2026-12-04T03:00:00Z");
const BOOKS_START = "2026-10-01";

let midtransKey: TestKey;

beforeAll(() => {
  midtransKey = generateTestKey();
});

function resolverFor(failing: Record<string, string> = {}) {
  return stubResolver({ [keyName()]: midtransKey }, failing);
}

async function signedPayout(mime: MimeOptions = {}, sign: SignOptions = {}): Promise<string> {
  return signMessage(buildPayoutMime(mime), midtransKey, sign);
}

async function diagnose(raw: string, resolver = resolverFor()): Promise<string> {
  return (await diagnoseMidtransPayoutEmail(Buffer.from(raw), { resolver, now: NOW, booksStart: BOOKS_START })).join("\n");
}

/** Values from the synthetic email that must never appear in the output. */
const SECRETS = [
  FAKE_PAYOUT_ID,
  "Toko",
  "Contoh",
  "5678",
  "239.000",
  "234.560",
  "owner@example.test",
  "noreply@midtrans.com",
  "Payout Request",
  "fake-0001",
  ...DEFAULT_DESTINATION.map(([, value]) => value).filter((value) => value !== ""),
];

function expectNoSecrets(output: string): void {
  for (const secret of SECRETS) expect(output).not.toContain(secret);
}

describe("diagnoseMidtransPayoutEmail", () => {
  test("a valid Midtrans signature: tags, pass, key found, no rule failed; no private value printed", async () => {
    const raw = await signedPayout();
    const output = await diagnose(raw);
    expect(output).toContain("line endings: ");
    expect(output).toMatch(/line endings: \d+ CRLF, 0 bare LF, 0 bare CR/);
    expect(output).toContain("starts with: a header line");
    expect(output).toContain("header/body separator: CRLF CRLF");
    expect(output).toContain(`signature 1: d=${MIDTRANS_SIGNING_DOMAIN} s=${TEST_SELECTOR} a=rsa-sha256 c=relaxed/relaxed l=absent`);
    expect(output).toMatch(/h= names: .*from.*/);
    expect(output).toContain("mailauth: result=pass reason=-");
    expect(output).toContain("key lookup: found");
    expect(output).toContain("signature rules (§4.2): none failed");
    expect(output).toContain("message rules (§4.2): none failed");
    expect(output).toContain("verdict: authenticated");
    expectNoSecrets(output);
  });

  test("a changed body: body hash did not verify, dkim_fail", async () => {
    const raw = (await signedPayout()).replace("Rp&nbsp;234.560,00", "Rp&nbsp;934.560,00");
    const output = await diagnose(raw);
    expect(output).toContain('mailauth: result=neutral reason="body hash did not verify"');
    expect(output).toContain("signature rules (§4.2): dkim_fail");
    expect(output).toContain("verdict: rejected (dkim_fail)");
  });

  test("a file saved with LF line endings is counted as such", async () => {
    const raw = (await signedPayout()).replace(/\r\n/g, "\n");
    const output = await diagnose(raw);
    expect(output).toMatch(/line endings: 0 CRLF, \d+ bare LF, 0 bare CR/);
    expect(output).toContain("header/body separator: LF LF");
    expectNoSecrets(output);
  });

  test("an mbox From_ line in front is reported", async () => {
    const output = await diagnose(`From someone Fri Nov 20 04:12:00 2026\r\n${await signedPayout()}`);
    expect(output).toContain('starts with: an mbox "From " line (not a header)');
    expectNoSecrets(output);
  });

  test("a missing key: NXDOMAIN, no key", async () => {
    const output = await diagnose(await signedPayout({}, { selector: "gone" }));
    expect(output).toContain('mailauth: result=neutral reason="no key"');
    expect(output).toContain("key lookup: NXDOMAIN");
    expect(output).toContain("verdict: rejected (dkim_fail)");
  });

  test("a temporary DNS failure: the error code and a retryable verdict", async () => {
    const output = await diagnose(await signedPayout(), resolverFor({ [keyName()]: "ESERVFAIL" }));
    expect(output).toContain('mailauth: result=temperror reason="DNS failure: ESERVFAIL"');
    expect(output).toContain("key lookup: error ESERVFAIL");
    expect(output).toContain("verdict: temporary DNS failure (retryable)");
  });

  test("every failing rule is listed, not only the first", async () => {
    const raw = await signedPayout(
      { from: "Midtrans <someone@example.test>", subject: "Hello", date: "Sat, 01 Aug 2026 10:00:00 +0700" },
      { headerList: ["from", "subject", "to"], maxBodyLength: 200, algorithm: "rsa-sha1" },
    );
    const output = await diagnose(raw);
    expect(output).toContain("l=present");
    expect(output).toContain("signature rules (§4.2): dkim_body_length_limited, dkim_weak_algorithm, dkim_headers_unsigned, dkim_fail");
    expect(output).toContain("message rules (§4.2): from_mismatch, subject_mismatch, date_out_of_range");
    expect(output).not.toContain("someone@example.test");
    expect(output).not.toContain("Hello");
  });

  test("a foreign signature is not looked up and counts as dkim_wrong_domain", async () => {
    const raw = await signedPayout({}, { domain: "evilmidtrans.com" });
    const output = await diagnose(raw);
    expect(output).toContain("d=evilmidtrans.com");
    expect(output).toContain("key lookup: not looked up (not a Midtrans name)");
    expect(output).toContain("message rules (§4.2): dkim_wrong_domain");
  });

  test("hostile tag values are replaced by placeholders", async () => {
    const raw = await signedPayout();
    const tampered = raw.replace(`s=${TEST_SELECTOR}`, "s=Toko Contoh 5678").replace("a=rsa-sha256", "a=Toko;5678");
    const output = await diagnose(tampered);
    expect(output).toContain("s=<invalid>");
    expectNoSecrets(output);
  });

  test("a forward as attachment diagnoses the attached original too", async () => {
    const output = await diagnose(wrapAsAttachment(await signedPayout()));
    expect(output).toContain("[top message]");
    expect(output).toContain("attached message/rfc822 parts: 1");
    expect(output).toContain("[attached message]");
    expect(output).toContain("verdict: authenticated (attached original)");
    expectNoSecrets(output);
  });
});

describe("diagnoseMidtransPayoutEmail: x= expiry", () => {
  test("prints t=/x= as dates, the window, the re-verification and dkim_expired", async () => {
    const raw = await signedPayout({}, { signTime: new Date("2026-11-19T21:12:00Z"), expires: new Date("2026-11-26T21:12:00Z") });
    const output = await diagnose(raw);
    expect(output).toContain("t=2026-11-19T21:12:00Z x=2026-11-26T21:12:00Z window=168 h (7.00 days)");
    expect(output).toContain('mailauth: result=neutral reason="expired"');
    expect(output).toContain("re-verified as of t=: result=pass reason=-");
    expect(output).toContain("signature rules (§4.2): dkim_expired");
    expect(output).toContain("verdict: authenticated_expired (dkim_expired), needs the owner's review");
    expectNoSecrets(output);
  });

  test("no t=/x= prints placeholders", async () => {
    const output = await diagnose((await signedPayout()).replace(/t=\d+;\s*/, ""));
    expect(output).toContain("t=<absent> x=<absent> window=-");
  });
});
