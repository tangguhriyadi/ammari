import { describe, expect, test } from "vitest";
import { MAX_VIDEO_BYTES, validateVideoDuration, validateVideoUploadRequest } from "./validation";

describe("validateVideoUploadRequest", () => {
  test("accepts mp4, mov and webm by extension, with the declared type matching or missing", () => {
    expect(validateVideoUploadRequest({ fileName: "a.mp4", contentType: "video/mp4", bytes: 10 })).toEqual({ ok: true, extension: "mp4", contentType: "video/mp4", bytes: 10 });
    expect(validateVideoUploadRequest({ fileName: "IMG_1.MOV", contentType: "", bytes: 10 })).toMatchObject({ ok: true, extension: "mov", contentType: "video/quicktime" });
    expect(validateVideoUploadRequest({ fileName: "c.webm", contentType: "application/octet-stream", bytes: 10 })).toMatchObject({ ok: true, contentType: "video/webm" });
  });

  test("refuses other extensions and a declared type that contradicts the extension", () => {
    for (const fileName of ["a.avi", "a.mkv", "a.gif", "noext", "a.mp4.exe", "x.constructor", "x.toString"]) {
      expect(validateVideoUploadRequest({ fileName, contentType: "", bytes: 10 })).toEqual({ ok: false, error: "Format video harus MP4, MOV, atau WebM." });
    }
    expect(validateVideoUploadRequest({ fileName: "a.mp4", contentType: "image/png", bytes: 10 }).ok).toBe(false);
  });

  test("size: 1 byte up to exactly 300 MB", () => {
    expect(validateVideoUploadRequest({ fileName: "a.mp4", contentType: "video/mp4", bytes: MAX_VIDEO_BYTES }).ok).toBe(true);
    expect(validateVideoUploadRequest({ fileName: "a.mp4", contentType: "video/mp4", bytes: MAX_VIDEO_BYTES + 1 })).toEqual({ ok: false, error: "Ukuran video maksimal 300 MB." });
    expect(validateVideoUploadRequest({ fileName: "a.mp4", contentType: "video/mp4", bytes: 0 }).ok).toBe(false);
    expect(validateVideoUploadRequest({ fileName: "a.mp4", contentType: "video/mp4", bytes: 1.5 }).ok).toBe(false);
  });
});

describe("validateVideoDuration", () => {
  test("up to 60 s (with half a second of container slack)", () => {
    expect(validateVideoDuration(10_000)).toBeNull();
    expect(validateVideoDuration(60_400)).toBeNull();
    expect(validateVideoDuration(60_600)).toBe("Durasi video maksimal 60 detik.");
    expect(validateVideoDuration(0)).toBe("Durasi video tidak terbaca.");
    expect(validateVideoDuration(Number.NaN)).toBe("Durasi video tidak terbaca.");
  });
});
