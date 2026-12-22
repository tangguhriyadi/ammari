import { z } from "zod";
import { FAQ_ANSWER_MAX_LENGTH, FAQ_MAX_ITEMS, FAQ_QUESTION_MAX_LENGTH, type FaqItem } from "@ammari/db/faq";

// ---------- /faq content schema ----------
//
// Pure (no server-only, no DB): used by the server action, the server helper AND the client form.
// The limits live in @ammari/db/faq so apps/web reads a stored list with the same ones.

export { FAQ_ANSWER_MAX_LENGTH, FAQ_MAX_ITEMS, FAQ_QUESTION_MAX_LENGTH, type FaqItem };

export const faqItemSchema = z.object({
  id: z.string().trim().min(1).max(64),
  question: z.string().trim().min(1, "Pertanyaan wajib diisi.").max(FAQ_QUESTION_MAX_LENGTH, `Pertanyaan maksimal ${FAQ_QUESTION_MAX_LENGTH} karakter.`),
  answer: z.string().trim().min(1, "Jawaban wajib diisi.").max(FAQ_ANSWER_MAX_LENGTH, `Jawaban maksimal ${FAQ_ANSWER_MAX_LENGTH} karakter.`),
});

/** What the editor saves. An empty list is allowed as a draft (publishing needs at least one). */
export const saveFaqDraftSchema = z.object({
  items: z
    .array(faqItemSchema)
    .max(FAQ_MAX_ITEMS, `Maksimal ${FAQ_MAX_ITEMS} pertanyaan.`)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, "Pertanyaan ganda. Muat ulang halaman."),
});
export type SaveFaqDraftInput = z.infer<typeof saveFaqDraftSchema>;

/** A question a staff member just added: empty. `id` is supplied by the caller. */
export function emptyFaqItem(id: string): FaqItem {
  return { id, question: "", answer: "" };
}
