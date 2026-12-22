import { z } from "zod";
import { ANALYTICS_PATH_MAX, ANALYTICS_UTM_MAX, type AnalyticsEventType } from "@ammari/db/schema";
import { storedPath } from "./paths";

// The beacon's body (docs/plans/visitor-analytics.md §3.1, §3.2 step 6). Strict: unknown keys, an
// unknown event, any query parameter other than the three UTM values, or a path that is not a plain
// pathname are refused; nothing free-form is ever stored. Pure, client-safe (the beacon in S3 shares
// the event codes).

export const BEACON_EVENT_CODES = { pv: "page_view", vi: "view_item", atc: "add_to_cart", bc: "begin_checkout" } as const satisfies Record<string, AnalyticsEventType>;
export type BeaconEventCode = keyof typeof BEACON_EVENT_CODES;

/** The raw body cap (bytes). A real payload is about 200. */
export const BEACON_MAX_BYTES = 1024;
const REFERRER_MAX = 2048;
const HOST_MAX = 253;

// RFC 3986 pchar plus "/" (percent-encoded bytes allowed), no "?" or "#", never "//" at the start.
const PATHNAME = /^\/(?!\/)[A-Za-z0-9\-._~%!$&'()*+,;=:@/]*$/;
const EXCLUDED_PATH = /^\/(?:api|preview|_next)(?:\/|$)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;

const utmValue = z
  .string()
  .max(ANALYTICS_UTM_MAX)
  .refine((value) => !CONTROL.test(value))
  .transform((value) => value.trim().toLowerCase() || null);

const schema = z.strictObject({
  e: z.enum(Object.keys(BEACON_EVENT_CODES) as [BeaconEventCode, ...BeaconEventCode[]]),
  p: z
    .string()
    .max(ANALYTICS_PATH_MAX)
    .regex(PATHNAME)
    .refine((path) => !EXCLUDED_PATH.test(path)),
  r: z.string().max(REFERRER_MAX).optional(),
  q: z
    .strictObject({
      utm_source: utmValue.optional(),
      utm_medium: utmValue.optional(),
      utm_campaign: utmValue.optional(),
    })
    .optional(),
  i: z.string().regex(UUID).optional(),
});

export interface BeaconEvent {
  eventType: AnalyticsEventType;
  path: string;
  productId: string | null;
  referrerHost: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
}

export type ParsedBeacon = { ok: true; event: BeaconEvent } | { ok: false };

/** The referrer's host, or null when it is our own site (internal navigation, owner answer 5),
 * unparsable, or not http(s)/android-app. Only the host is ever kept. */
export function externalReferrerHost(referrer: string | undefined, ownHosts: readonly string[]): string | null {
  if (!referrer) return null;
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "android-app:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "" || host.length > HOST_MAX) return null;
  if (ownHosts.includes(host)) return null;
  return host;
}

export function parseBeaconPayload(body: string, ownHosts: readonly string[]): ParsedBeacon {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { ok: false };
  const { e, p, r, q, i } = parsed.data;
  const eventType = BEACON_EVENT_CODES[e];
  const needsProduct = eventType === "view_item" || eventType === "add_to_cart";
  if (needsProduct !== (i !== undefined)) return { ok: false };
  return {
    ok: true,
    event: {
      eventType,
      path: storedPath(p),
      productId: i?.toLowerCase() ?? null,
      referrerHost: externalReferrerHost(r, ownHosts),
      utmSource: q?.utm_source ?? null,
      utmMedium: q?.utm_medium ?? null,
      utmCampaign: q?.utm_campaign ?? null,
    },
  };
}
