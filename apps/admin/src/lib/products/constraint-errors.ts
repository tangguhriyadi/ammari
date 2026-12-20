import { errorLogFields } from "@ammari/commerce/errors";

export const GENERIC_SAVE_ERROR = "Gagal menyimpan, coba lagi.";

/** Friendly messages for check constraints a product save can trip, by constraint name. */
const CHECK_VIOLATION_MESSAGES: Record<string, string> = {
  products_is_published_on_storefront_active_check: "Produk nonaktif tidak bisa tampil di toko online.",
  products_base_price_check: "Harga dasar tidak valid.",
  products_highlights_allowed_check: "Keunggulan produk tidak valid.",
  products_highlights_no_duplicates_check: "Keunggulan produk tidak boleh sama.",
  products_highlights_max_check: "Maksimal 5 keunggulan produk.",
  products_shipping_weight_grams_check: "Berat kirim tidak valid.",
  products_discount_price_amount_check: "Harga diskon tidak valid.",
  products_discount_enabled_price_check: "Isi harga diskon sebelum mengaktifkan diskon.",
  products_discount_window_check: "Jadwal diskon tidak valid.",
};

function postgresFields(error: unknown): { code?: string; constraint_name?: string } | null {
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  return typeof cause === "object" && cause !== null && "code" in cause ? (cause as { code?: string; constraint_name?: string }) : null;
}

/** A friendly form error for a Postgres integrity-constraint violation (SQLSTATE class 23), or
 * null when `error` is something else (a real bug, or a Next interrupt) that must keep throwing.
 * 23514 is mapped by constraint name; any other constraint error gets the generic message. The
 * raw error is logged (class + code only, never the message — it carries query parameters). */
export function friendlyConstraintError(error: unknown): string | null {
  const fields = postgresFields(error);
  if (!fields?.code?.startsWith("23")) return null;
  console.error("product save: constraint violation", { ...errorLogFields(error), constraint: fields.constraint_name });
  if (fields.code === "23514" && fields.constraint_name) {
    return CHECK_VIOLATION_MESSAGES[fields.constraint_name] ?? GENERIC_SAVE_ERROR;
  }
  return GENERIC_SAVE_ERROR;
}
