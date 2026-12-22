import { describe, expect, test, vi } from "vitest";
import { LogThrottle } from "./log-throttle";

describe("LogThrottle", () => {
  test("one line per key per interval, then reports how many it held back", () => {
    let now = 0;
    const throttle = new LogThrottle(1_000, () => now);
    const emit = vi.fn();
    throttle.log("a", emit);
    throttle.log("a", emit);
    throttle.log("a", emit);
    throttle.log("b", emit);
    expect(emit.mock.calls).toEqual([[0], [0]]);
    now = 1_000;
    throttle.log("a", emit);
    expect(emit.mock.calls.at(-1)).toEqual([2]);
  });
});
