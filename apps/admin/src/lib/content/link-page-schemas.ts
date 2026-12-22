import { z } from "zod";
import {
  LINK_PAGE_LABEL_MAX_LENGTH,
  LINK_PAGE_MAX_BUTTONS,
  LINK_PAGE_URL_MAX_LENGTH,
  buildDefaultLinkButtons,
  isValidLinkPageUrl,
  type LinkPageButton,
} from "@ammari/db/link-page";

// ---------- /links (link-in-bio) content schema ----------
//
// Pure (no server-only, no DB): used by the server action, the server helpers AND the client form.
// The URL rule itself lives in @ammari/db/link-page so apps/web re-checks the very same rule before
// rendering a stored button.

export { LINK_PAGE_LABEL_MAX_LENGTH, LINK_PAGE_MAX_BUTTONS, LINK_PAGE_URL_MAX_LENGTH, buildDefaultLinkButtons, type LinkPageButton };

export const LINK_PAGE_URL_MESSAGE = "Tautan harus diawali https:// atau berupa halaman di situs ini yang diawali \"/\" (mis. /products/cyra).";

export const linkPageButtonSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1, "Label tombol wajib diisi.").max(LINK_PAGE_LABEL_MAX_LENGTH, `Label tombol maksimal ${LINK_PAGE_LABEL_MAX_LENGTH} karakter.`),
  url: z
    .string()
    .trim()
    .min(1, "Tautan wajib diisi.")
    .max(LINK_PAGE_URL_MAX_LENGTH, `Tautan maksimal ${LINK_PAGE_URL_MAX_LENGTH} karakter.`)
    .refine(isValidLinkPageUrl, LINK_PAGE_URL_MESSAGE),
  isVisible: z.boolean(),
});

/** What the editor saves. An empty list is allowed (the page then shows only the logo). */
export const linkPageContentSchema = z.object({
  buttons: z
    .array(linkPageButtonSchema)
    .max(LINK_PAGE_MAX_BUTTONS, `Maksimal ${LINK_PAGE_MAX_BUTTONS} tombol.`)
    .refine((buttons) => new Set(buttons.map((button) => button.id)).size === buttons.length, "Tombol ganda. Muat ulang halaman."),
});
export type LinkPageContent = z.infer<typeof linkPageContentSchema>;
