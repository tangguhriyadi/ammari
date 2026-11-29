import { describe, expect, test } from "vitest";
import { closeDeadlineOf, monthLabel, periodCloseRefusal, periodMonthsToShow, periodReopenRefusal, PERIOD_MESSAGES } from "./period-rules";

// Month close rules (docs/plans/accounting.md §7, D-22, D-23; books-from-october.md §4.6, S5): one set of
// books from the books start (1 Oct 2026 after migration 0068), closed in order from October 2026.

const START = "2026-10-01";

describe("periodCloseRefusal", () => {
  test("a month before the books, a malformed month, an already closed month", () => {
    expect(periodCloseRefusal("2026-09-01", "2027-06-01", new Set(), START)).toBe(PERIOD_MESSAGES.beforeBooks);
    expect(periodCloseRefusal("2026-10-15", "2027-06-01", new Set(), START)).toBe(PERIOD_MESSAGES.invalidMonth);
    expect(periodCloseRefusal("2026-10-01", "2027-06-01", new Set([START]), START)).toBe(PERIOD_MESSAGES.alreadyClosed);
  });

  test("only after the month has ended (Jakarta day)", () => {
    expect(periodCloseRefusal("2026-11-01", "2026-11-30", new Set([START]), START)).toBe(PERIOD_MESSAGES.notEnded);
    expect(periodCloseRefusal("2026-11-01", "2026-12-01", new Set([START]), START)).toBeNull();
  });

  test("October 2026 is the first month: nothing before it needs closing", () => {
    expect(periodCloseRefusal("2026-10-01", "2026-12-08", new Set(), START)).toBeNull();
  });

  test("months close in order from October: November waits for October, December for both", () => {
    expect(periodCloseRefusal("2026-11-01", "2026-12-08", new Set(), START)).toBe(PERIOD_MESSAGES.earlierOpen("Oktober 2026"));
    expect(periodCloseRefusal("2026-11-01", "2026-12-08", new Set([START]), START)).toBeNull();
    expect(periodCloseRefusal("2026-12-01", "2027-01-05", new Set([START]), START)).toBe(PERIOD_MESSAGES.earlierOpen("November 2026"));
    expect(periodCloseRefusal("2026-12-01", "2027-01-05", new Set([START, "2026-11-01"]), START)).toBeNull();
  });

  test("December 2026 is an ordinary month (no trial month)", () => {
    expect(periodCloseRefusal("2026-12-01", "2027-06-01", new Set([START, "2026-11-01"]), START)).toBeNull();
    expect(periodCloseRefusal("2027-01-01", "2027-06-01", new Set([START, "2026-11-01"]), START)).toBe(PERIOD_MESSAGES.earlierOpen("Desember 2026"));
  });
});

describe("the pre-October contribution blocker (books-from-october.md §5, S6)", () => {
  test("October cannot close while the proposal is non-empty and unposted; no other month is held by it", () => {
    expect(periodCloseRefusal(START, "2026-12-08", new Set(), START, { contributionPending: true })).toBe(PERIOD_MESSAGES.contributionPending);
    expect(periodCloseRefusal(START, "2026-12-08", new Set(), START, { contributionPending: false })).toBeNull();
    expect(periodCloseRefusal("2026-11-01", "2026-12-08", new Set([START]), START, { contributionPending: true })).toBeNull();
    // The order rules still come first: a month that has not ended says so.
    expect(periodCloseRefusal(START, "2026-10-20", new Set(), START, { contributionPending: true })).toBe(PERIOD_MESSAGES.notEnded);
  });
});

describe("deadline and listing", () => {
  test("the close target is the 10th of the next month (D-23), across a year end", () => {
    expect(closeDeadlineOf("2026-12-01")).toBe("2027-01-10");
    expect(closeDeadlineOf("2027-01-01")).toBe("2027-02-10");
    expect(closeDeadlineOf("2027-12-01")).toBe("2028-01-10");
  });

  test("October and November 2026 have no target date: they close as soon as they are reviewed (A4)", () => {
    expect(closeDeadlineOf("2026-10-01")).toBeNull();
    expect(closeDeadlineOf("2026-11-01")).toBeNull();
  });

  test("months listed from the books start through the current month", () => {
    expect(periodMonthsToShow("2026-11-29", START)).toEqual(["2026-10-01", "2026-11-01"]);
    expect(periodMonthsToShow("2027-01-04", START)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01"]);
    // Before the books start: at least its first month.
    expect(periodMonthsToShow("2026-09-20", START)).toEqual(["2026-10-01"]);
    expect(monthLabel("2027-02-01")).toBe("Februari 2027");
  });
});

describe("periodReopenRefusal", () => {
  test("only a closed month, and the newest closed month first", () => {
    expect(periodReopenRefusal(START, new Set())).toBe(PERIOD_MESSAGES.notClosed);
    expect(periodReopenRefusal(START, new Set([START, "2026-11-01", "2026-12-01"]))).toBe(PERIOD_MESSAGES.laterClosed("Desember 2026"));
    expect(periodReopenRefusal("2026-12-01", new Set([START, "2026-11-01", "2026-12-01"]))).toBeNull();
  });
});
