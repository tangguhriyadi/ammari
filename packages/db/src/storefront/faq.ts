// Shared, pure rules for the FAQ page /faq. Imported by apps/admin (validation, editor) AND
// apps/web (rendering, JSON-LD, llms.txt), so both apps agree on the limits and on how a stored list
// is read. No DB access here, safe in a client component.
//
// The list lives in info_pages (slug "faq") as JSON text in draft_body / published_body, so it uses
// the same draft + publish + activity-log path as every other info page.

export const FAQ_MAX_ITEMS = 30;
export const FAQ_QUESTION_MAX_LENGTH = 200;
export const FAQ_ANSWER_MAX_LENGTH = 2000;

export interface FaqItem {
  /** Stable per item (React key, reorder); not shown anywhere. */
  id: string;
  question: string;
  /** Plain text. Line breaks are kept; bare https:// addresses become links when shown. */
  answer: string;
}

/** The text exactly as the JSON-LD and llms.txt carry it: CRLF folded to LF, trimmed. */
export function normalizeFaqText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

/** What is saved in draft_body / published_body. "" (nothing saved yet) for an empty list. Always
 * the same bytes for the same list, so draft-vs-published comparison by string is exact. */
export function serializeFaqItems(items: readonly FaqItem[]): string {
  if (items.length === 0) return "";
  return JSON.stringify(items.map((item) => ({ id: item.id, question: item.question, answer: item.answer })));
}

/** Reads a stored list tolerantly (a direct DB edit must never crash a page): keeps well-formed
 * entries with a non-empty question and answer, at most the maximum. Anything else is []. */
export function parseStoredFaqItems(stored: string | null | undefined): FaqItem[] {
  if (!stored) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const items: FaqItem[] = [];
  for (const entry of raw) {
    if (items.length >= FAQ_MAX_ITEMS) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { id, question, answer } = entry as Record<string, unknown>;
    if (typeof question !== "string" || typeof answer !== "string") continue;
    const q = normalizeFaqText(question);
    const a = normalizeFaqText(answer);
    if (!q || !a) continue;
    items.push({ id: typeof id === "string" && id ? id : `faq-${items.length + 1}`, question: q, answer: a });
  }
  return items;
}

export type FaqAnswerPart = { type: "text"; text: string } | { type: "link"; href: string; text: string };

const URL_PATTERN = /https:\/\/[^\s<>"']+/g;

/** Splits an answer into plain text and https links. Trailing punctuation stays outside the link.
 * Only https URLs with a host become links (never javascript:, http:, mailto:). The parts joined
 * give back the answer exactly. */
export function splitFaqAnswer(answer: string): FaqAnswerPart[] {
  const parts: FaqAnswerPart[] = [];
  let last = 0;
  for (const match of answer.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    const candidate = match[0].replace(/[.,;:!?)\]]+$/, "");
    let valid = false;
    try {
      const url = new URL(candidate);
      valid = url.protocol === "https:" && url.hostname.includes(".") && !url.username && !url.password;
    } catch {
      valid = false;
    }
    if (!valid) continue;
    if (start > last) parts.push({ type: "text", text: answer.slice(last, start) });
    parts.push({ type: "link", href: candidate, text: candidate });
    last = start + candidate.length;
  }
  if (last < answer.length) parts.push({ type: "text", text: answer.slice(last) });
  return parts;
}
