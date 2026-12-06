import { readFileSync } from "node:fs";
import { POSTING_START_DATE } from "../src/dates";
import { diagnoseMidtransPayoutEmail } from "../src/midtrans-payout/diagnose";
import { parseMidtransPayoutEmail } from "../src/midtrans-payout/parse";
import { MidtransPayoutTemporaryError, verifyMidtransPayoutEmail } from "../src/midtrans-payout/verify";

// Owner-run local check of a real Midtrans "Payout Request" .eml against verify + parse
// (docs/plans/midtrans-payout-email.md §11 row 2, runbook R0). Read-only: no database, no writes. It looks up
// Midtrans' DKIM key in real DNS. It prints ONLY the DKIM verdict and signing domain, the rule/parse result as
// codes, the payout id and four amounts. Never a name, account digit, header or body, and never an error
// message (which could quote input), only its class or code.
//
//   pnpm --filter @ammari/accounting midtrans-payout:check <path-to.eml>
//   pnpm --filter @ammari/accounting midtrans-payout:check --diagnose <path-to.eml>
//
// --diagnose prints only why DKIM/§4.2 does or does not pass (src/midtrans-payout/diagnose.ts): line-ending
// counts, each DKIM-Signature's d=/s=/a=/c=/l= presence/h= names, mailauth's result and reason, the key
// lookup outcome and our rule codes. It does not parse the body and prints no payout id or amount.

function rupiah(sen: number): string {
  const whole = Math.floor(sen / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `Rp ${whole},${String(sen % 100).padStart(2, "0")}`;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const diagnose = args.includes("--diagnose");
  const paths = args.filter((arg) => arg !== "--diagnose");
  const path = paths[0];
  if (!path || paths.length !== 1 || path.startsWith("--")) {
    console.log("usage: midtrans-payout:check [--diagnose] <path-to.eml>");
    return 2;
  }
  const raw = readFileSync(path);
  if (diagnose) {
    try {
      for (const line of await diagnoseMidtransPayoutEmail(raw, { now: new Date(), booksStart: POSTING_START_DATE })) console.log(line);
      return 0;
    } catch (error) {
      console.log(`error: ${error instanceof Error ? error.name : "unknown"}`);
      return 1;
    }
  }
  let verified;
  try {
    verified = await verifyMidtransPayoutEmail(raw, { now: new Date(), booksStart: POSTING_START_DATE });
  } catch (error) {
    if (error instanceof MidtransPayoutTemporaryError) console.log("dkim: temporary DNS failure (retryable), try again");
    else console.log(`error: ${error instanceof RangeError ? "too_large" : error instanceof Error ? error.name : "unknown"}`);
    return 1;
  }

  if (verified.kind === "rejected") {
    console.log(verified.dkimDomain ? `dkim: pass (${verified.dkimDomain})` : "dkim: fail");
    console.log(`verify: rejected (${verified.reason})`);
    return 1;
  }
  if (verified.kind === "authenticated_expired") {
    console.log(`dkim: expired, valid as of its t= (${verified.dkimDomain})${verified.wrapped ? " [forward as attachment]" : ""}`);
    console.log(`verify: authenticated_expired (${verified.code}), would be stored as Perlu dicek`);
  } else {
    console.log(`dkim: pass (${verified.dkimDomain})${verified.wrapped ? " [forward as attachment]" : ""}`);
  }

  const parsed = parseMidtransPayoutEmail({ html: verified.email.html, text: verified.email.text });
  if (!parsed.ok) {
    console.log(`parse: problems (${parsed.problems.join(", ")})`);
    console.log(`payout id: ${parsed.payoutId ?? "-"}`);
    return 1;
  }
  const fields = parsed.fields;
  console.log("parse: ok");
  console.log(`payout id: ${fields.payoutId}`);
  console.log(`gross: ${rupiah(fields.grossSen)}`);
  console.log(`mdr: ${rupiah(fields.mdrSen)}`);
  console.log(`transaction fee + refund + transfer fee: ${rupiah(fields.transactionFeeSen + fields.refundSen + fields.transferFeeSen)}`);
  console.log(`net: ${rupiah(fields.netSen)}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.log(`error: ${error instanceof Error ? error.name : "unknown"}`);
    process.exit(1);
  },
);
