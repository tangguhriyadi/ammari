import { describe, expect, test } from "vitest";
import { FAQ_ANSWER_MAX_LENGTH, FAQ_MAX_ITEMS, FAQ_QUESTION_MAX_LENGTH, emptyFaqItem, faqItemSchema, saveFaqDraftSchema } from "./faq-schemas";
import { infoPageHasUnpublishedChanges, withNeverSavedInfoPages, type InfoPageRow } from "./info-pages-types";
import { parseStoredFaqItems, serializeFaqItems, splitFaqAnswer } from "@ammari/db/faq";

function item(overrides: Record<string, unknown> = {}) {
  return { id: "a", question: "Apakah bisa tukar ukuran?", answer: "Bisa, dalam 3 hari.", ...overrides };
}

function items(count: number) {
  return Array.from({ length: count }, (_, index) => item({ id: `id-${index}`, question: `Pertanyaan ${index}` }));
}

describe("faq item", () => {
  test("needs a question and an answer, trimmed", () => {
    const parsed = faqItemSchema.parse(item({ question: "  Ongkir? ", answer: "  Gratis.  " }));
    expect(parsed.question).toBe("Ongkir?");
    expect(parsed.answer).toBe("Gratis.");
    expect(faqItemSchema.safeParse(item({ question: "   " })).success).toBe(false);
    expect(faqItemSchema.safeParse(item({ answer: "" })).success).toBe(false);
    expect(faqItemSchema.safeParse(item({ id: "" })).success).toBe(false);
  });

  test("question and answer have a maximum length", () => {
    expect(faqItemSchema.safeParse(item({ question: "a".repeat(FAQ_QUESTION_MAX_LENGTH) })).success).toBe(true);
    expect(faqItemSchema.safeParse(item({ question: "a".repeat(FAQ_QUESTION_MAX_LENGTH + 1) })).success).toBe(false);
    expect(faqItemSchema.safeParse(item({ answer: "a".repeat(FAQ_ANSWER_MAX_LENGTH) })).success).toBe(true);
    expect(faqItemSchema.safeParse(item({ answer: "a".repeat(FAQ_ANSWER_MAX_LENGTH + 1) })).success).toBe(false);
  });

  test("keeps line breaks and links in the answer", () => {
    const answer = "Baris satu.\nBaris dua: https://ammari.id/shipping";
    expect(faqItemSchema.parse(item({ answer })).answer).toBe(answer);
  });
});

describe("faq content", () => {
  test("allows an empty draft, up to 30 questions, and refuses a 31st", () => {
    expect(FAQ_MAX_ITEMS).toBe(30);
    expect(saveFaqDraftSchema.safeParse({ items: [] }).success).toBe(true);
    expect(saveFaqDraftSchema.safeParse({ items: items(30) }).success).toBe(true);
    const tooMany = saveFaqDraftSchema.safeParse({ items: items(31) });
    expect(tooMany.success).toBe(false);
    if (!tooMany.success) expect(tooMany.error.issues[0]?.message).toBe("Maksimal 30 pertanyaan.");
  });

  test("refuses duplicate ids and an incomplete item anywhere in the list", () => {
    expect(saveFaqDraftSchema.safeParse({ items: [item(), item()] }).success).toBe(false);
    expect(saveFaqDraftSchema.safeParse({ items: [item({ id: "x" }), { ...emptyFaqItem("y") }] }).success).toBe(false);
  });
});

describe("stored faq list", () => {
  test("round-trips, and an empty list is stored as an empty string", () => {
    const list = [{ id: "a", question: "Q1?", answer: "A1\nlanjut" }, { id: "b", question: "Q2?", answer: "A2" }];
    expect(parseStoredFaqItems(serializeFaqItems(list))).toEqual(list);
    expect(serializeFaqItems([])).toBe("");
    expect(parseStoredFaqItems("")).toEqual([]);
    expect(parseStoredFaqItems(null)).toEqual([]);
  });

  test("reads a damaged value tolerantly instead of throwing", () => {
    expect(parseStoredFaqItems("{not json")).toEqual([]);
    expect(parseStoredFaqItems('{"a":1}')).toEqual([]);
    expect(parseStoredFaqItems('[{"question":"Q","answer":""},{"question":1,"answer":"x"},null,{"id":"k","question":"Q?","answer":"A"}]')).toEqual([
      { id: "k", question: "Q?", answer: "A" },
    ]);
  });

  test("answer links: only https addresses, trailing punctuation stays outside", () => {
    expect(splitFaqAnswer("Lihat https://ammari.id/shipping, ya.")).toEqual([
      { type: "text", text: "Lihat " },
      { type: "link", href: "https://ammari.id/shipping", text: "https://ammari.id/shipping" },
      { type: "text", text: ", ya." },
    ]);
    expect(splitFaqAnswer("http://x.example javascript:alert(1)")).toEqual([{ type: "text", text: "http://x.example javascript:alert(1)" }]);
    expect(splitFaqAnswer("tanpa tautan")).toEqual([{ type: "text", text: "tanpa tautan" }]);
  });
});

describe("never-saved info pages", () => {
  test("about and faq are listed as unpublished placeholders when no row exists, in canonical order", () => {
    const row: InfoPageRow = { id: "1", slug: "shipping", title: "Pengiriman", draftBody: "", draftUpdatedAt: new Date(), publishedBody: null, publishedAt: null };
    const rows = withNeverSavedInfoPages([row]);
    expect(rows.map((r) => r.slug)).toEqual(["shipping", "about", "faq"]);
    for (const placeholder of rows.slice(1)) {
      expect(placeholder.id).toBe("");
      expect(placeholder.publishedBody).toBeNull();
      expect(infoPageHasUnpublishedChanges(placeholder)).toBe(false);
    }
  });
});
