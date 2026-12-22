import { beforeEach, describe, expect, test, vi } from "vitest";
import { ActionError } from "@/lib/errors";

// replaceVideoPosterAction always answers with a typed result (never throws to the page), except
// for Next's own interrupts from the permission check. The session, the video lookup and the
// poster write are mocked: this is about the action's result contract, not the image pipeline
// (covered by lib/products/image-processing.test.ts).

const { getStaffSessionMock, getVideoOwnerMock, replaceVideoPosterMock, revalidateVideoOwnerMock } = vi.hoisted(() => ({
  getStaffSessionMock: vi.fn(),
  getVideoOwnerMock: vi.fn(),
  replaceVideoPosterMock: vi.fn(),
  revalidateVideoOwnerMock: vi.fn(),
}));
vi.mock("@/lib/auth/staff-session", () => ({ getStaffSession: getStaffSessionMock }));
vi.mock("@/lib/videos/queries", () => ({ getVideoOwner: getVideoOwnerMock, replaceVideoPoster: replaceVideoPosterMock }));
vi.mock("@/lib/videos/runtime", () => ({ kickVideoQueue: vi.fn(), revalidateVideoOwner: revalidateVideoOwnerMock }));
vi.mock("@/lib/admin-revalidate", () => ({ revalidateAdmin: vi.fn() }));

// next.config.ts enables experimental.authInterrupts, which Next exposes to forbidden() as this env
// var; without it (plain vitest) forbidden() throws an ordinary Error instead of its interrupt.
process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = "true";

const { replaceVideoPosterAction } = await import("./actions");

const VIDEO_ID = "11111111-1111-4111-8111-111111111111";
const MB = 1024 * 1024;

function session(permissionKeys: string[]) {
  return { staffUser: { id: "staff-1", name: "Staf", email: "staf@example.test", roleId: "r" }, role: { id: "r", key: "r", name: "R" }, permissionKeys };
}

function form(file: File | null, videoId = VIDEO_ID): FormData {
  const data = new FormData();
  data.set("videoId", videoId);
  if (file) data.set("file", file);
  return data;
}

const jpeg = (bytes: number, type = "image/jpeg") => new File([new Uint8Array(bytes)], "poster.jpg", { type });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  getStaffSessionMock.mockReset().mockResolvedValue(session(["products.manage", "content.manage"]));
  getVideoOwnerMock.mockReset().mockResolvedValue({ ownerKind: "product", productId: "p1", status: "ready", sourceKey: "k", sourceBytes: 1 });
  replaceVideoPosterMock.mockReset().mockResolvedValue(undefined);
  revalidateVideoOwnerMock.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("replaceVideoPosterAction", () => {
  test("ok for a valid image, for product, hero and homepage-section videos", async () => {
    for (const ownerKind of ["product", "hero", "home_video"] as const) {
      getVideoOwnerMock.mockResolvedValueOnce({ ownerKind, productId: ownerKind === "product" ? "p1" : null, status: "ready", sourceKey: "k", sourceBytes: 1 });
      expect(await replaceVideoPosterAction(form(jpeg(3 * MB)))).toEqual({ ok: true, data: undefined });
    }
    expect(replaceVideoPosterMock).toHaveBeenCalledTimes(3);
  });

  test("a file over 20 MB or of another type is refused with the inline message, nothing written", async () => {
    expect(await replaceVideoPosterAction(form(jpeg(20 * MB + 1)))).toEqual({ ok: false, error: "Ukuran gambar maksimal 20 MB." });
    expect(await replaceVideoPosterAction(form(jpeg(10, "image/gif")))).toEqual({ ok: false, error: "Format gambar harus JPG, PNG, atau WebP." });
    expect(replaceVideoPosterMock).not.toHaveBeenCalled();
  });

  test("a refusal from the image pipeline comes back as its own message", async () => {
    replaceVideoPosterMock.mockRejectedValueOnce(new ActionError("Format file harus JPEG, PNG, atau WebP."));
    expect(await replaceVideoPosterAction(form(jpeg(100)))).toEqual({ ok: false, error: "Format file harus JPEG, PNG, atau WebP." });
  });

  test("an unexpected server error is a typed result, never thrown", async () => {
    replaceVideoPosterMock.mockRejectedValueOnce(new Error("sharp: VipsJpeg: premature end"));
    expect(await replaceVideoPosterAction(form(jpeg(100)))).toEqual({ ok: false, error: "Gagal mengganti poster. Coba lagi." });
    expect(console.error).toHaveBeenCalledWith("[videos] poster replacement failed", expect.objectContaining({ videoId: VIDEO_ID }));
  });

  test("a cache refresh failing AFTER the poster was replaced still reports success (the poster did change)", async () => {
    revalidateVideoOwnerMock.mockRejectedValueOnce(new Error("products lookup timed out"));
    expect(await replaceVideoPosterAction(form(jpeg(100)))).toEqual({ ok: true, data: undefined });
    expect(console.warn).toHaveBeenCalledWith("[videos] poster replaced, but the cache refresh failed", expect.objectContaining({ videoId: VIDEO_ID }));
  });

  test("bad input is a typed result", async () => {
    expect(await replaceVideoPosterAction(form(null))).toEqual({ ok: false, error: "Input tidak valid." });
    expect(await replaceVideoPosterAction(form(jpeg(100), "x"))).toEqual({ ok: false, error: "Input tidak valid." });
    getVideoOwnerMock.mockResolvedValueOnce(null);
    expect(await replaceVideoPosterAction(form(jpeg(100)))).toEqual({ ok: false, error: "Video tidak ditemukan." });
  });

  test("without the permission it still answers forbidden (the interrupt is not swallowed)", async () => {
    getStaffSessionMock.mockResolvedValueOnce(session(["orders.view"]));
    await expect(replaceVideoPosterAction(form(jpeg(100)))).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;403/) });
    expect(replaceVideoPosterMock).not.toHaveBeenCalled();
  });
});
