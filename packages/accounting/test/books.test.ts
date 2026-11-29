import { describe, expect, test } from "vitest";
import { bookSegmentOf, crossesCutover, resolveReportRange, segmentStartOf } from "../src/books";

// One set of books from the books start (books-from-october.md §4.6, S5): 1 Oct 2026 after migration 0068.
const START = "2026-10-01";

describe("bookSegmentOf / segmentStartOf", () => {
  test("before the start: no books; from the start: one official segment (no trial month)", () => {
    expect(bookSegmentOf("2026-09-30", START)).toBe("before");
    expect(bookSegmentOf(START, START)).toBe("official");
    expect(bookSegmentOf("2026-12-15", START)).toBe("official");
    expect(bookSegmentOf("2027-01-01", START)).toBe("official");
  });

  test("balances are summed from the books start; a date before them is an empty window", () => {
    expect(segmentStartOf("2026-10-17", START)).toBe(START);
    expect(segmentStartOf("2026-12-31", START)).toBe(START);
    expect(segmentStartOf("2027-03-17", START)).toBe(START);
    expect(segmentStartOf("2026-09-15", START)).toBe("2026-09-15");
  });

  test("the start is an argument: the value read from accounting_books", () => {
    expect(bookSegmentOf("2026-10-15", "2026-12-01")).toBe("before");
    expect(segmentStartOf("2027-01-05", "2026-12-01")).toBe("2026-12-01");
  });
});

describe("crossesCutover", () => {
  test("only between before-the-books and the books; December to January is the same books", () => {
    expect(crossesCutover("2026-12-20", "2027-01-05", START)).toBe(false);
    expect(crossesCutover("2026-10-01", "2026-11-30", START)).toBe(false);
    expect(crossesCutover("2026-09-30", "2026-10-01", START)).toBe(true);
  });
});

describe("resolveReportRange", () => {
  test("a range inside the books is kept, December to January included (no cut-over at 1 Jan)", () => {
    expect(resolveReportRange({ from: "2026-12-01", to: "2027-01-31" }, START)).toEqual({
      from: "2026-12-01",
      to: "2027-01-31",
      segmentStart: START,
      segment: "official",
      adjusted: false,
      booksStart: START,
    });
    expect(resolveReportRange({ from: "2026-10-01", to: "2026-10-31" }, START)).toMatchObject({ from: "2026-10-01", adjusted: false });
  });

  test("a range reaching back before the books starts at 1 Oct 2026", () => {
    expect(resolveReportRange({ from: "2026-09-01", to: "2026-11-30" }, START)).toEqual({
      from: START,
      to: "2026-11-30",
      segmentStart: START,
      segment: "official",
      adjusted: true,
      booksStart: START,
    });
  });

  test("a range wholly before the books is kept as asked (and is empty)", () => {
    expect(resolveReportRange({ from: "2026-09-01", to: "2026-09-30" }, START)).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
      segmentStart: "2026-09-01",
      segment: "before",
      adjusted: false,
      booksStart: START,
    });
  });
});
