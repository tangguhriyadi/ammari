import type { LinkPageButton } from "@ammari/db/link-page";

// Plain types + helpers for Konten > Halaman Link, importable from the server page, the server
// helpers and the "use client" form alike (no server-only, no DB).

export interface LinkPageEditorState {
  buttons: LinkPageButton[];
  /** True until the first draft save: `buttons` are then the defaults, not stored ones. */
  neverSaved: boolean;
  hasUnpublishedChanges: boolean;
  publishedAt: Date | null;
}

/** A button a staff member just added: visible, empty. `id` is supplied by the caller. */
export function emptyLinkButton(id: string): LinkPageButton {
  return { id, label: "", url: "", isVisible: true };
}

/** Draft vs published, as plain JSON (what `published_buttons` always is: a column copy of the
 * draft). A draft that was never saved has nothing to publish. */
export function linkPageHasUnpublishedChanges(draft: unknown, published: unknown): boolean {
  if (draft === null || draft === undefined) return false;
  return JSON.stringify(draft) !== JSON.stringify(published ?? null);
}
