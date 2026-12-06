import { db } from "@ammari/db";
import { handleMidtransPayoutInbound } from "@/lib/inbound/midtrans-payout-email";

// The Cloudflare Email Worker's ingest endpoint for Midtrans payout emails (docs/plans/midtrans-payout-email.md
// §3.3). proxy.ts lets exactly this path through without a staff session: the HMAC check in the handler is the
// authorization. All checks and answers live in lib/inbound/midtrans-payout-email.ts.
export async function POST(request: Request): Promise<Response> {
  return handleMidtransPayoutInbound(request, { db, hmacKey: process.env.MIDTRANS_PAYOUT_EMAIL_HMAC_KEY });
}
