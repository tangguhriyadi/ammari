import { describe, expect, test, vi } from "vitest";
import { friendlyConstraintError, GENERIC_SAVE_ERROR } from "./constraint-errors";

function pgError(code: string, constraint_name?: string): Error {
  return Object.assign(new Error("Failed query"), { code, constraint_name });
}

describe("friendlyConstraintError", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  test("maps 23514 by constraint name", () => {
    expect(friendlyConstraintError(pgError("23514", "products_is_published_on_storefront_active_check"))).toBe(
      "Produk nonaktif tidak bisa tampil di toko online.",
    );
  });

  test("also reads a .cause-wrapped error", () => {
    const wrapped = new Error("wrapped", { cause: pgError("23514", "products_base_price_check") });
    expect(friendlyConstraintError(wrapped)).toBe("Harga dasar tidak valid.");
  });

  test("unknown check constraint and other 23xxx codes get the generic message", () => {
    expect(friendlyConstraintError(pgError("23514", "something_else"))).toBe(GENERIC_SAVE_ERROR);
    expect(friendlyConstraintError(pgError("23503", "x_fkey"))).toBe(GENERIC_SAVE_ERROR);
  });

  test("non-constraint errors return null so they keep throwing", () => {
    expect(friendlyConstraintError(new Error("boom"))).toBeNull();
    expect(friendlyConstraintError(pgError("40001"))).toBeNull();
  });
});
