import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { dkimSign } from "mailauth";

// Synthetic Midtrans "Payout Request" emails for the midtrans-payout tests (docs/plans/midtrans-payout-email.md
// §11 row 2). Modelled on the layout of the real 20 Nov 2026 email (§1): the "Your payout P… has been processed
// successfully" sentence, a six-row Payout Summary table and a Destination Account block. Every name, digit and
// amount here is made up; the real .eml is never in the repo.

export const FAKE_PAYOUT_ID = "P123456789";

export type Row = readonly [label: string, value: string];

export const DEFAULT_SUMMARY: readonly Row[] = [
  ["Gross payout amount", "Rp 239.000,00"],
  ["MDR", "-Rp 4.440,00"],
  ["Transaction fee", "Rp 0,00"],
  ["Refund", "Rp 0,00"],
  ["Transfer fee", "Rp 0,00"],
  ["Net (Rounded) Payout Amount", "Rp 234.560,00"],
];

/** A made-up account number shown in full, as the real email does (live test, 6 Dec 2026). Tests assert it
 * never reaches a stored field, a log line, an audit row or a rendered page: only its last 4 digits (5678). */
export const FAKE_FULL_ACCOUNT_NUMBER = "7319024465678";

/** The real layout (live test, 6 Dec 2026): the account number in full and a "Branch Name" row with an empty
 * value. */
export const DEFAULT_DESTINATION: readonly Row[] = [
  ["Account Number", FAKE_FULL_ACCOUNT_NUMBER],
  ["Account Name", "Toko  Contoh   Sejahtera"],
  ["Bank Name", "BCA"],
  ["Branch Name", ""],
];

/** The layout the parser was first written against: a masked number and a filled branch. Still accepted. */
export const MASKED_DESTINATION: readonly Row[] = [
  ["Account Number", "******5678"],
  ["Account Name", "Toko  Contoh   Sejahtera"],
  ["Bank Name", "BCA"],
  ["Branch", "KCP Contoh Raya"],
];

export interface PayoutBodyOptions {
  payoutId?: string;
  /** How many times the "Your payout … has been processed successfully" sentence appears (default 1). */
  sentenceCount?: number;
  summary?: readonly Row[];
  destination?: readonly Row[];
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function htmlRows(rows: readonly Row[]): string {
  return rows
    .map(([label, value]) => `\n          <tr>\n            <td style="padding:4px">${escapeHtml(label)}</td>\n            <td style="padding:4px;text-align:right">${escapeHtml(value).replace(/^(-?)Rp /, "$1Rp&nbsp;")}</td>\n          </tr>`)
    .join("");
}

/** The HTML part: nested layout tables, as transactional email templates are built. */
export function buildPayoutHtml(options: PayoutBodyOptions = {}): string {
  const payoutId = options.payoutId ?? FAKE_PAYOUT_ID;
  const sentence = `<p>Your payout <strong>${escapeHtml(payoutId)}</strong> has been processed successfully. The funds will be transferred to your registered bank account.</p>`;
  return `<!DOCTYPE html>
<html>
<head><style>td { font-family: Arial; } /* <tr><td>Refund</td><td>Rp 9,00</td></tr> */</style></head>
<body>
<!-- <table><tr><td>MDR</td><td>Rp 1,00</td></tr></table> -->
<table width="100%"><tr><td>
  <table width="600">
    <tr><td><h2>Payout Request</h2></td></tr>
    <tr><td>
      <p>Hi Toko Contoh,</p>
      ${Array.from({ length: options.sentenceCount ?? 1 }, () => sentence).join("\n      ")}
    </td></tr>
    <tr><td>
      <h3>Payout Summary</h3>
      <table>${htmlRows(options.summary ?? DEFAULT_SUMMARY)}
      </table>
      <p>Decimals &ge; 0,5 are rounded up, otherwise down.</p>
    </td></tr>
    <tr><td>
      <h3>Destination Account</h3>
      <table>${htmlRows(options.destination ?? DEFAULT_DESTINATION)}
      </table>
    </td></tr>
    <tr><td><a href="https://dashboard.example.test/payouts/download">Download Payout Details</a> (expires in 7 days)</td></tr>
  </table>
</td></tr></table>
</body>
</html>
`;
}

/** The text/plain part (the parser's fallback when there is no HTML part). */
export function buildPayoutText(options: PayoutBodyOptions = {}): string {
  const payoutId = options.payoutId ?? FAKE_PAYOUT_ID;
  const sentence = `Your payout ${payoutId} has been processed successfully. The funds will be transferred to your registered bank account.`;
  const lines = [
    "Payout Request",
    "",
    "Hi Toko Contoh,",
    ...Array.from({ length: options.sentenceCount ?? 1 }, () => sentence),
    "",
    "Payout Summary",
    ...(options.summary ?? DEFAULT_SUMMARY).map(([label, value]) => `${label}: ${value}`),
    "",
    "Destination Account",
    ...(options.destination ?? DEFAULT_DESTINATION).map(([label, value]) => `${label}\t${value}`),
  ];
  return `${lines.join("\n")}\n`;
}

export interface MimeOptions extends PayoutBodyOptions {
  from?: string;
  subject?: string;
  date?: string;
  /** Extra raw header lines, added above From. */
  extraHeaders?: readonly string[];
  parts?: "both" | "html" | "text";
}

function crlf(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

/** A whole unsigned RFC 5322 message (CRLF line endings). */
export function buildPayoutMime(options: MimeOptions = {}): string {
  const boundary = "----=_Part_0_fake";
  const parts = options.parts ?? "both";
  const headers = [
    ...(options.extraHeaders ?? []),
    `From: ${options.from ?? "Midtrans <noreply@midtrans.com>"}`,
    "To: owner@example.test",
    `Subject: ${options.subject ?? "Payout Request"}`,
    `Date: ${options.date ?? "Fri, 20 Nov 2026 04:12:00 +0700"}`,
    "Message-ID: <fake-0001@reporting.mp.midtrans.com>",
    "MIME-Version: 1.0",
  ];
  const textPart = `Content-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\n${buildPayoutText(options)}`;
  const htmlPart = `Content-Type: text/html; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\n${buildPayoutHtml(options)}`;
  let body: string;
  if (parts === "both") {
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    body = `--${boundary}\n${textPart}\n--${boundary}\n${htmlPart}\n--${boundary}--\n`;
  } else {
    const [contentHeaders, content] = (parts === "html" ? htmlPart : textPart).split("\n\n", 2) as [string, string];
    headers.push(...contentHeaders.split("\n"));
    body = content;
  }
  return crlf(`${headers.join("\n")}\n\n${body}`);
}

// ---------- DKIM ----------

export interface TestKey {
  privateKeyPem: string;
  /** The p= value of the DNS key record. */
  publicKeyBase64: string;
}

export function generateTestKey(): TestKey {
  const { privateKey, publicKey }: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyBase64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

export interface SignOptions {
  domain?: string;
  selector?: string;
  algorithm?: string;
  headerList?: readonly string[];
  maxBodyLength?: number;
  /** t= (default: now). */
  signTime?: Date;
  /** x=; omitted unless set. */
  expires?: Date;
}

export const MIDTRANS_SIGNING_DOMAIN = "reporting.mp.midtrans.com";
export const TEST_SELECTOR = "fake2026";

/** Prepends a DKIM-Signature made with `key`. */
export async function signMessage(message: string, key: TestKey, options: SignOptions = {}): Promise<string> {
  const result = await dkimSign(message, {
    algorithm: options.algorithm,
    signTime: options.signTime,
    expires: options.expires,
    signatureData: [
      {
        signingDomain: options.domain ?? MIDTRANS_SIGNING_DOMAIN,
        selector: options.selector ?? TEST_SELECTOR,
        privateKey: key.privateKeyPem,
        headerList: options.headerList ? [...options.headerList] : undefined,
        maxBodyLength: options.maxBodyLength,
      },
    ],
  });
  if (result.errors.length > 0) throw new Error(`dkimSign failed: ${result.errors.map((error) => String(error)).join("; ")}`);
  return result.signatures + message;
}

export type Resolver = (name: string, rrtype: string) => Promise<string[][]>;

/** A DNS resolver that serves the given key records (name -> key) and nothing else (ENOTFOUND). Names in
 * `failing` throw the given DNS error code instead (ESERVFAIL, ETIMEOUT: a temporary failure). */
export function stubResolver(keys: Record<string, TestKey>, failing: Record<string, string> = {}): Resolver & { lookups: string[] } {
  const lookups: string[] = [];
  const resolver = async (queried: string, rrtype: string): Promise<string[][]> => {
    const name = queried.toLowerCase(); // DNS names are case-insensitive
    lookups.push(`${rrtype} ${name}`);
    const failCode = failing[name];
    if (failCode !== undefined) {
      throw Object.assign(new Error(`queryTxt ${failCode} ${name}`), { code: failCode });
    }
    const key = keys[name];
    if (rrtype === "TXT" && key) return [[`v=DKIM1; k=rsa; p=${key.publicKeyBase64}`]];
    throw Object.assign(new Error(`queryTxt ENOTFOUND ${name}`), { code: "ENOTFOUND" });
  };
  return Object.assign(resolver, { lookups });
}

export function keyName(domain: string = MIDTRANS_SIGNING_DOMAIN, selector: string = TEST_SELECTOR): string {
  return `${selector}._domainkey.${domain}`;
}

/** Gmail's "Forward as attachment": a new message from the owner with the original attached as
 * message/rfc822, optionally signed by the owner's provider. */
export function wrapAsAttachment(inner: string, attachments = 1): string {
  const boundary = "----=_wrap_fake";
  const attached = Array.from(
    { length: attachments },
    () => `--${boundary}\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment; filename="Payout Request.eml"\r\n\r\n${inner}\r\n`,
  ).join("");
  return (
    `From: Pemilik <owner@example.test>\r\nTo: payout@in.example.test\r\nSubject: Fwd: Payout Request\r\n` +
    `Date: Sat, 21 Nov 2026 09:00:00 +0700\r\nMessage-ID: <wrap-0001@example.test>\r\nMIME-Version: 1.0\r\n` +
    `Content-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n` +
    `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n---------- Forwarded message ---------\r\n\r\n` +
    attached +
    `--${boundary}--\r\n`
  );
}
