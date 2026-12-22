import { createHmac } from "node:crypto";
import { ANALYTICS_SALT_BYTES, VISITOR_KEY_BYTES } from "@ammari/db/schema";

// The visitor key (docs/plans/visitor-analytics.md §2): HMAC-SHA256 under today's salt of the
// client's rate-limit bucket (IPv4 as is, IPv6 as its /64) and User-Agent, cut to 16 bytes. Neither
// input is stored; once the day's salt is deleted the key cannot be linked to anything, not even by
// us. Server-only by nature (node:crypto), shared by the ingest route and checkout attribution (S4).

export function visitorKey(salt: Buffer, ipBucket: string, userAgent: string): Buffer {
  if (salt.length !== ANALYTICS_SALT_BYTES) throw new Error(`analytics salt must be ${ANALYTICS_SALT_BYTES} bytes`);
  return createHmac("sha256", salt).update(`${ipBucket}\n${userAgent}`, "utf8").digest().subarray(0, VISITOR_KEY_BYTES);
}
