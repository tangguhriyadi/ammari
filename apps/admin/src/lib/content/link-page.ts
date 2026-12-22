import "server-only";
import { eq } from "drizzle-orm";
import { storefrontLinkPage, storeSettings } from "@ammari/db/schema";
import { buildDefaultLinkButtons, parseStoredLinkButtons } from "@ammari/db/link-page";
import { ActionError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database } from "@/lib/db";
import type { LinkPageContent } from "./link-page-schemas";
import { linkPageHasUnpublishedChanges, type LinkPageEditorState } from "./link-page-types";

// ---------- /links (link-in-bio): draft/publish on the singleton storefront_link_page row ----------
//
// Independent of the homepage's atomic publish (a link list has no consistency requirement with the
// hero or the grid), so it has its own Terbitkan, like an info page. Every write locks the one row
// FOR UPDATE inside its transaction, so a save, a publish and a discard can never interleave
// (no check-then-write on stale data). Gated by `content.manage` at the action layer.

const COLUMNS = {
  id: storefrontLinkPage.id,
  draftButtons: storefrontLinkPage.draftButtons,
  publishedButtons: storefrontLinkPage.publishedButtons,
  publishedAt: storefrontLinkPage.publishedAt,
};

async function lockRow(tx: Database) {
  const [row] = await tx.select(COLUMNS).from(storefrontLinkPage).limit(1).for("update");
  if (!row) throw new ActionError("Halaman link tidak ditemukan.");
  return row;
}

/** The editor's starting point: the saved draft, or (never saved) the defaults built from the
 * social URLs in Pengaturan Toko. */
export async function getLinkPageEditorState(db: Database = defaultDb): Promise<LinkPageEditorState> {
  const [[row], [social]] = await Promise.all([
    db.select(COLUMNS).from(storefrontLinkPage).limit(1),
    db
      .select({ shopee: storeSettings.socialShopeeUrl, tiktok: storeSettings.socialTiktokUrl, instagram: storeSettings.socialInstagramUrl })
      .from(storeSettings)
      .limit(1),
  ]);
  const saved = parseStoredLinkButtons(row?.draftButtons ?? null);
  return {
    buttons: saved ?? buildDefaultLinkButtons(social ?? { shopee: null, tiktok: null, instagram: null }),
    neverSaved: saved === null,
    hasUnpublishedChanges: linkPageHasUnpublishedChanges(row?.draftButtons, row?.publishedButtons),
    publishedAt: row?.publishedAt ?? null,
  };
}

/** Saves the draft only (never touches the published buttons). `content` is already Zod-validated. */
export async function saveLinkPageDraft(content: LinkPageContent, actorStaffUserId: string | null, db: Database = defaultDb): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await lockRow(tx);
    const [after] = await tx
      .update(storefrontLinkPage)
      .set({ draftButtons: content.buttons, draftUpdatedAt: new Date() })
      .where(eq(storefrontLinkPage.id, before.id))
      .returning({ draftButtons: storefrontLinkPage.draftButtons });
    if (!after) throw new Error("failed to save the link page draft");
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "save_draft",
      entityType: "storefront_link_page",
      entityId: before.id,
      before: { buttons: before.draftButtons },
      after: { buttons: after.draftButtons },
    });
  });
}

/** Promotes the saved draft to the live page. Refused while nothing was ever saved. */
export async function publishLinkPage(actorStaffUserId: string | null, db: Database = defaultDb): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await lockRow(tx);
    if (before.draftButtons === null) throw new ActionError("Belum ada perubahan untuk diterbitkan. Simpan dulu.");
    const [after] = await tx
      .update(storefrontLinkPage)
      .set({ publishedButtons: before.draftButtons, publishedAt: new Date(), publishedByStaffUserId: actorStaffUserId })
      .where(eq(storefrontLinkPage.id, before.id))
      .returning({ publishedButtons: storefrontLinkPage.publishedButtons });
    if (!after) throw new Error("failed to publish the link page");
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "publish",
      entityType: "storefront_link_page",
      entityId: before.id,
      before: { buttons: before.publishedButtons },
      after: { buttons: after.publishedButtons },
    });
  });
}

/** Resets the draft to what is live (or to never-saved when nothing was ever published). */
export async function discardLinkPageDraft(actorStaffUserId: string | null, db: Database = defaultDb): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await lockRow(tx);
    const [after] = await tx
      .update(storefrontLinkPage)
      .set({ draftButtons: before.publishedButtons, draftUpdatedAt: new Date() })
      .where(eq(storefrontLinkPage.id, before.id))
      .returning({ draftButtons: storefrontLinkPage.draftButtons });
    if (!after) throw new Error("failed to discard the link page draft");
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "discard_draft",
      entityType: "storefront_link_page",
      entityId: before.id,
      before: { buttons: before.draftButtons },
      after: { buttons: after.draftButtons },
    });
  });
}
