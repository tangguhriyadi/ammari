// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

// "Ganti poster" (product, hero and homepage-section videos share this button). The Server Action
// and the browser downscale are mocked; the real request path is covered by
// e2e/video-poster.spec.ts.

const { replaceMock, downscaleMock } = vi.hoisted(() => ({ replaceMock: vi.fn(), downscaleMock: vi.fn() }));
vi.mock("../actions", () => ({ replaceVideoPosterAction: replaceMock }));
vi.mock("@/lib/products/client-image-resize", () => ({ downscaleImageForUpload: downscaleMock }));

import { PosterReplaceButton } from "./poster-replace-button";

const MB = 1024 * 1024;
/** A File whose `size` is what the test says, without allocating it. */
function fileOf(size: number, type = "image/jpeg", name = "poster.jpg"): File {
  const file = new File([new Uint8Array(4)], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

const onReplaced = vi.fn();

function pick(file: File) {
  fireEvent.change(screen.getByTestId("poster-file-input"), { target: { files: [file] } });
}

beforeEach(() => {
  replaceMock.mockReset().mockResolvedValue({ ok: true, data: undefined });
  downscaleMock.mockReset().mockImplementation(async (file: File) => ({ file: fileOf(Math.min(file.size, 1.4 * MB)), processed: true, inputBytes: file.size, outputBytes: 1.4 * MB, timingMs: 1 }));
  onReplaced.mockReset();
  render(<PosterReplaceButton videoId="11111111-1111-4111-8111-111111111111" onReplaced={onReplaced} />);
});

describe("PosterReplaceButton", () => {
  test("a 3 MB JPEG is downscaled, sent once with the video id, and replaces the poster", async () => {
    await act(async () => pick(fileOf(3 * MB)));
    expect(downscaleMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledTimes(1);
    const sent = replaceMock.mock.calls[0]![0] as FormData;
    expect(sent.get("videoId")).toBe("11111111-1111-4111-8111-111111111111");
    expect((sent.get("file") as File).size).toBe(1.4 * MB);
    expect(onReplaced).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("poster-error")).toBeNull();
  });

  test("25 MB: the inline size message, nothing sent", async () => {
    await act(async () => pick(fileOf(25 * MB)));
    expect(screen.getByTestId("poster-error").textContent).toBe("Ukuran gambar maksimal 20 MB.");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(downscaleMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(onReplaced).not.toHaveBeenCalled();
  });

  test("a wrong type: the inline format message, nothing sent", async () => {
    await act(async () => pick(fileOf(1 * MB, "image/gif", "poster.gif")));
    expect(screen.getByTestId("poster-error").textContent).toBe("Format gambar harus JPG, PNG, atau WebP.");
    expect(replaceMock).not.toHaveBeenCalled();
  });

  test("an image the browser could not shrink under the server cap: inline, nothing sent", async () => {
    downscaleMock.mockImplementationOnce(async (file: File) => ({ file, processed: false, inputBytes: file.size, outputBytes: file.size, timingMs: 1 }));
    await act(async () => pick(fileOf(15 * MB)));
    expect(screen.getByTestId("poster-error").textContent).toMatch(/tidak bisa diperkecil otomatis/);
    expect(replaceMock).not.toHaveBeenCalled();
  });

  test("the server's typed error shows inline", async () => {
    replaceMock.mockResolvedValueOnce({ ok: false, error: "Gagal mengganti poster. Coba lagi." });
    await act(async () => pick(fileOf(3 * MB)));
    expect(screen.getByTestId("poster-error").textContent).toBe("Gagal mengganti poster. Coba lagi.");
    expect(onReplaced).not.toHaveBeenCalled();
  });

  test("a request that never got an answer (the action rejects) shows inline, never throws to the page", async () => {
    replaceMock.mockRejectedValueOnce(new Error("An unexpected response was received from the server."));
    await act(async () => pick(fileOf(3 * MB)));
    expect(screen.getByTestId("poster-error").textContent).toBe("Gagal mengganti poster. Coba lagi.");
    expect(screen.getByRole("button", { name: "Ganti poster" })).not.toHaveAttribute("disabled");
  });

  test("the error clears on the next successful try", async () => {
    await act(async () => pick(fileOf(25 * MB)));
    expect(screen.getByTestId("poster-error")).toBeTruthy();
    await act(async () => pick(fileOf(3 * MB)));
    expect(screen.queryByTestId("poster-error")).toBeNull();
    expect(onReplaced).toHaveBeenCalledTimes(1);
  });
});
