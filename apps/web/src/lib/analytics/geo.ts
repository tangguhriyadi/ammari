import { ANALYTICS_GEO_MAX } from "@ammari/db/schema";

// Visitor location from Cloudflare's "Add visitor location headers" managed transform
// (docs/plans/visitor-analytics.md §3.3, §3.4). The headers can only reach the origin through
// Cloudflare (Authenticated Origin Pulls), so a client cannot set them. Until the owner enables the
// transform (after S4) they are missing: every field is then null ("Tidak diketahui") and nothing
// else changes. Never '' (the DB refuses it).

export interface Geo {
  country: string | null;
  region: string | null;
  city: string | null;
}

const CONTROL = /[\u0000-\u001f\u007f]/g;

/** Header values arrive as Latin-1-decoded bytes; a UTF-8 name ("São Paulo") is re-decoded when the
 * bytes are valid UTF-8, and kept as is otherwise. */
function decodeHeaderText(value: string): string {
  if (!/[\u0080-ÿ]/.test(value) || /[^\u0000-ÿ]/.test(value)) return value;
  const decoded = Buffer.from(value, "latin1").toString("utf8");
  return decoded.includes("�") ? value : decoded;
}

function text(value: string | null): string | null {
  if (value === null) return null;
  const cleaned = decodeHeaderText(value).replace(CONTROL, "").trim();
  if (cleaned === "") return null;
  return Array.from(cleaned).slice(0, ANALYTICS_GEO_MAX).join("");
}

export function readGeo(headers: Headers): Geo {
  const country = headers.get("cf-ipcountry")?.trim().toUpperCase() ?? "";
  return {
    // XX = unknown, T1 = Tor (Cloudflare's own codes).
    country: /^[A-Z]{2}$/.test(country) && country !== "XX" && country !== "T1" ? country : null,
    region: text(headers.get("cf-region")),
    city: text(headers.get("cf-ipcity")),
  };
}
