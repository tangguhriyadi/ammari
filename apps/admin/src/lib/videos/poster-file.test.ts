import { describe, expect, test } from "vitest";
import { POSTER_MAX_FILE_BYTES, POSTER_MAX_UPLOAD_BYTES, POSTER_UPLOAD_TOO_LARGE_ERROR, validatePosterFile, validatePosterUpload } from "./poster-file";

const MB = 1024 * 1024;

describe("validatePosterFile (before anything is sent)", () => {
  test("accepts JPEG, PNG and WebP up to 20 MB", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"]) {
      expect(validatePosterFile({ type, size: 3 * MB })).toBeNull();
      expect(validatePosterFile({ type, size: POSTER_MAX_FILE_BYTES })).toBeNull();
    }
  });

  test("over 20 MB or empty: the size message", () => {
    expect(validatePosterFile({ type: "image/jpeg", size: POSTER_MAX_FILE_BYTES + 1 })).toBe("Ukuran gambar maksimal 20 MB.");
    expect(validatePosterFile({ type: "image/jpeg", size: 25 * MB })).toBe("Ukuran gambar maksimal 20 MB.");
    expect(validatePosterFile({ type: "image/jpeg", size: 0 })).toBe("Ukuran gambar maksimal 20 MB.");
  });

  test("any other type (or none): the format message, checked before the size", () => {
    for (const type of ["image/gif", "image/heic", "image/svg+xml", "application/pdf", ""]) {
      expect(validatePosterFile({ type, size: 25 * MB })).toBe("Format gambar harus JPG, PNG, atau WebP.");
    }
  });
});

describe("validatePosterUpload (after the browser downscale)", () => {
  test("refuses only what the server image pipeline would (over 10 MB)", () => {
    expect(validatePosterUpload({ size: 2 * MB })).toBeNull();
    expect(validatePosterUpload({ size: POSTER_MAX_UPLOAD_BYTES })).toBeNull();
    expect(validatePosterUpload({ size: POSTER_MAX_UPLOAD_BYTES + 1 })).toBe(POSTER_UPLOAD_TOO_LARGE_ERROR);
  });
});
