import { beforeEach, describe, expect, test, vi } from "vitest";

// scheduleOrderAttribution is what placeOrderAction calls once the order is committed
// (docs/plans/visitor-analytics.md §4). Its contract: copy the placing request's headers NOW, run the
// insert in after() (never inline), and never throw, so an analytics problem cannot fail the order.

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  after: vi.fn(),
  record: vi.fn(),
  build: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/db", () => ({ defaultDb: { name: "db" } }));
vi.mock("./attribution", () => ({ recordOrderAttribution: mocks.record, buildAttributionRuntime: mocks.build }));

import { scheduleOrderAttribution } from "./attribute-order";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.build.mockReturnValue({ runtime: true });
  mocks.record.mockResolvedValue("recorded");
});

describe("scheduleOrderAttribution", () => {
  test("schedules the insert in after() and does not run it inline", async () => {
    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "UA" }));
    await scheduleOrderAttribution("order-1");
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  test("the scheduled task records with a copy of the request headers and the placing time", async () => {
    const original = new Headers({ "user-agent": "UA", "cf-connecting-ip": "203.0.113.5" });
    mocks.headers.mockResolvedValue(original);
    const before = Date.now();
    await scheduleOrderAttribution("order-1");
    const after = Date.now();

    // Request state changing after the action returns must not reach the task.
    original.set("user-agent", "changed-later");

    const task = mocks.after.mock.calls[0]![0] as () => Promise<void>;
    await expect(task()).resolves.toBeUndefined();

    expect(mocks.build).toHaveBeenCalledWith({ name: "db" });
    expect(mocks.record).toHaveBeenCalledTimes(1);
    const [runtime, orderId, request] = mocks.record.mock.calls[0]!;
    expect(runtime).toEqual({ runtime: true });
    expect(orderId).toBe("order-1");
    expect(request.headers).not.toBe(original);
    expect(request.headers.get("user-agent")).toBe("UA");
    expect(request.headers.get("cf-connecting-ip")).toBe("203.0.113.5");
    expect(request.at.getTime()).toBeGreaterThanOrEqual(before);
    expect(request.at.getTime()).toBeLessThanOrEqual(after);
  });

  test("does not throw and logs when the request headers cannot be read", async () => {
    mocks.headers.mockRejectedValue(new Error("outside a request scope"));
    await expect(scheduleOrderAttribution("order-1")).resolves.toBeUndefined();
    expect(mocks.after).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  test("does not throw when after() itself throws", async () => {
    mocks.headers.mockResolvedValue(new Headers());
    mocks.after.mockImplementation(() => {
      throw new Error("after() outside a request");
    });
    await expect(scheduleOrderAttribution("order-1")).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});
