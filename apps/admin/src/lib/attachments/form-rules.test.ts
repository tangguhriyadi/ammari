import { describe, expect, test } from "vitest";
import {
  ATTACHMENT_LIMITS,
  ATTACHMENT_MESSAGES,
  attachmentCountLabel,
  attachmentDraftProblems,
  attachmentSlotsLeft,
  descriptionLength,
  descriptionProblem,
  voidReasonProblem,
} from "./form-rules";

// docs/plans/books-from-october.md §6.2, §7.2 (S8): the uploader's own checks, the same answers the
// server (rules.ts) and the database (0069) give.

describe("descriptionProblem", () => {
  test("3-200 characters after trimming", () => {
    expect(descriptionProblem("")).toBe(ATTACHMENT_MESSAGES.description);
    expect(descriptionProblem("  ab  ")).toBe(ATTACHMENT_MESSAGES.description);
    expect(descriptionProblem("abc")).toBeNull();
    expect(descriptionProblem(`  ${"a".repeat(200)}  `)).toBeNull();
    expect(descriptionProblem("a".repeat(201))).toBe(ATTACHMENT_MESSAGES.description);
  });

  test("an emoji counts once, as in the database: two are too short", () => {
    expect(descriptionLength("👍👍")).toBe(2);
    expect(descriptionProblem("👍👍")).toBe(ATTACHMENT_MESSAGES.description);
    expect(descriptionProblem("👍👍👍")).toBeNull();
  });

  test("the counter counts the trimmed text", () => {
    expect(descriptionLength("  Struk toko  ")).toBe(10);
  });
});

describe("voidReasonProblem", () => {
  test("required, then 3-500 characters after trimming", () => {
    expect(voidReasonProblem("   ")).toBe(ATTACHMENT_MESSAGES.reasonRequired);
    expect(voidReasonProblem("ab")).toBe(ATTACHMENT_MESSAGES.reasonLength);
    expect(voidReasonProblem("abc")).toBeNull();
    expect(voidReasonProblem("a".repeat(500))).toBeNull();
    expect(voidReasonProblem("a".repeat(501))).toBe(ATTACHMENT_MESSAGES.reasonLength);
  });
});

describe("attachmentSlotsLeft", () => {
  test("10 at most, never negative", () => {
    expect(ATTACHMENT_LIMITS.max).toBe(10);
    expect(attachmentSlotsLeft(0)).toBe(10);
    expect(attachmentSlotsLeft(9)).toBe(1);
    expect(attachmentSlotsLeft(10)).toBe(0);
    expect(attachmentSlotsLeft(12)).toBe(0);
  });
});

describe("attachmentDraftProblems", () => {
  const draft = (key: string, description: string) => ({ key, description });

  test("at least one file", () => {
    expect(attachmentDraftProblems([])).toEqual({ list: ATTACHMENT_MESSAGES.required, descriptions: {} });
  });

  test("at most 10 files", () => {
    const drafts = Array.from({ length: 11 }, (_, index) => draft(`k${index}`, "Struk"));
    expect(attachmentDraftProblems(drafts)).toEqual({ list: ATTACHMENT_MESSAGES.tooMany, descriptions: {} });
  });

  test("every file needs its own description, reported by key", () => {
    expect(attachmentDraftProblems([draft("a", "Struk toko"), draft("b", ""), draft("c", "ok")])).toEqual({
      list: null,
      descriptions: { b: ATTACHMENT_MESSAGES.description, c: ATTACHMENT_MESSAGES.description },
    });
  });

  test("null when everything is fine", () => {
    expect(attachmentDraftProblems([draft("a", "Struk toko")])).toBeNull();
  });
});

describe("attachmentCountLabel", () => {
  test("the lists' paperclip text", () => {
    expect(attachmentCountLabel(1)).toBe("1 lampiran");
    expect(attachmentCountLabel(3)).toBe("3 lampiran");
    expect(attachmentCountLabel(0)).toBe("Tanpa lampiran");
  });
});
