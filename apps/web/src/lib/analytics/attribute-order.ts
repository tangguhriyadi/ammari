import "server-only";
import { after } from "next/server";
import { headers } from "next/headers";
import { errorLogFields } from "@ammari/commerce/errors";
import { defaultDb } from "@/lib/db";
import { buildAttributionRuntime, recordOrderAttribution } from "./attribution";

/** Called by placeOrderAction once the order is committed: copies the placing request's headers now
 * (request state is not read later), and records the order's visitor key after the response. Never
 * throws and never delays the answer; see ./attribution.ts. */
export async function scheduleOrderAttribution(orderId: string): Promise<void> {
  try {
    const copy = new Headers(await headers());
    const at = new Date();
    after(() => recordOrderAttribution(buildAttributionRuntime(defaultDb), orderId, { headers: copy, at }).then(() => undefined));
  } catch (error) {
    console.error("[analytics] order attribution was not scheduled; the order is unaffected", errorLogFields(error));
  }
}
