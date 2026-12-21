import { describe, expect, test } from "vitest";
import { MAX_PROCESSING_ATTEMPTS, nextVideoState, RETRIES_EXHAUSTED_REASON, UPLOAD_ABANDONED_REASON } from "./state";

describe("nextVideoState", () => {
  test("happy path: uploading -> processing -> ready", () => {
    expect(nextVideoState("uploading", { type: "uploadCompleted" })).toEqual({ ok: true, status: "processing", failureReason: null, clearLease: true });
    expect(nextVideoState("processing", { type: "transcoded" })).toEqual({ ok: true, status: "ready", failureReason: null, clearLease: true });
  });

  test("a permanent error fails at once with its reason; a transient one retries until the attempts run out", () => {
    expect(nextVideoState("processing", { type: "permanentError", reason: "Durasi video maksimal 60 detik." })).toMatchObject({ status: "failed", failureReason: "Durasi video maksimal 60 detik." });
    expect(nextVideoState("processing", { type: "transientError", attempts: 1 })).toMatchObject({ status: "processing", failureReason: null });
    expect(nextVideoState("processing", { type: "transientError", attempts: MAX_PROCESSING_ATTEMPTS })).toMatchObject({ status: "failed", failureReason: RETRIES_EXHAUSTED_REASON });
  });

  test("abandoned uploads fail; a failed video can be retried", () => {
    expect(nextVideoState("uploading", { type: "uploadAbandoned" })).toMatchObject({ status: "failed", failureReason: UPLOAD_ABANDONED_REASON });
    expect(nextVideoState("failed", { type: "retryRequested" })).toMatchObject({ status: "processing" });
  });

  test("every event from the wrong state is refused (no skipping, no going back from ready)", () => {
    expect(nextVideoState("uploading", { type: "transcoded" })).toEqual({ ok: false });
    expect(nextVideoState("ready", { type: "permanentError", reason: "x" })).toEqual({ ok: false });
    expect(nextVideoState("ready", { type: "retryRequested" })).toEqual({ ok: false });
    expect(nextVideoState("processing", { type: "uploadCompleted" })).toEqual({ ok: false });
    expect(nextVideoState("failed", { type: "transcoded" })).toEqual({ ok: false });
    expect(nextVideoState("processing", { type: "retryRequested" })).toEqual({ ok: false });
  });
});
