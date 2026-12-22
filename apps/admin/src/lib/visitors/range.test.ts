import { describe, expect, test } from "vitest";
import { eachDay, resolveVisitorRange, visitorRangeParamsFromSearch } from "./range";

// 2026-12-23 10:00 Jakarta.
const NOW = new Date("2026-12-23T03:00:00Z");

describe("resolveVisitorRange", () => {
  test("defaults to 7 days including today", () => {
    expect(resolveVisitorRange({}, NOW)).toMatchObject({ range: "7d", fromDate: "2026-12-17", toDate: "2026-12-23", days: 7, previousFromDate: "2026-12-10", previousToDate: "2026-12-16" });
  });

  test("today compares with the day before", () => {
    expect(resolveVisitorRange({ range: "today" }, NOW)).toMatchObject({ range: "today", fromDate: "2026-12-23", toDate: "2026-12-23", days: 1, previousFromDate: "2026-12-22", previousToDate: "2026-12-22" });
  });

  test("30 days includes today", () => {
    expect(resolveVisitorRange({ range: "30d" }, NOW)).toMatchObject({ fromDate: "2026-11-24", toDate: "2026-12-23", days: 30, previousFromDate: "2026-10-25", previousToDate: "2026-11-23" });
  });

  test("uses the Jakarta day, not the UTC one", () => {
    // 2026-12-22 18:00 UTC is already 23 Dec 01:00 in Jakarta.
    expect(resolveVisitorRange({ range: "today" }, new Date("2026-12-22T18:00:00Z")).toDate).toBe("2026-12-23");
  });

  test("a valid custom range is kept", () => {
    expect(resolveVisitorRange({ range: "custom", from: "2026-12-01", to: "2026-12-10" }, NOW)).toMatchObject({ range: "custom", days: 10, previousFromDate: "2026-11-21", previousToDate: "2026-11-30", customRequested: true, customInvalid: false });
  });

  test.each([
    ["from after to", { from: "2026-12-10", to: "2026-12-01" }],
    ["to in the future", { from: "2026-12-01", to: "2026-12-24" }],
    ["more than 366 days", { from: "2025-12-01", to: "2026-12-23" }],
    ["not a date", { from: "2026-13-01", to: "2026-12-23" }],
  ])("an invalid custom range (%s) falls back to 7 days and says so", (_name, dates) => {
    expect(resolveVisitorRange({ range: "custom", ...dates }, NOW)).toMatchObject({ range: "7d", days: 7, customRequested: true, customInvalid: true });
  });

  test("custom with no dates opens the form without an error", () => {
    expect(resolveVisitorRange({ range: "custom" }, NOW)).toMatchObject({ range: "7d", customRequested: true, customInvalid: false });
  });

  test("exactly 366 days is allowed", () => {
    expect(resolveVisitorRange({ range: "custom", from: "2025-12-23", to: "2026-12-23" }, NOW)).toMatchObject({ range: "custom", days: 366 });
  });

  test("an unknown range is the default", () => {
    expect(resolveVisitorRange({ range: "yesterday" }, NOW).range).toBe("7d");
  });
});

test("a repeated search key takes its first value", () => {
  expect(visitorRangeParamsFromSearch({ range: ["30d", "today"], from: undefined })).toEqual({ range: "30d", from: undefined, to: undefined });
});

test("eachDay lists an inclusive range", () => {
  expect(eachDay("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});
