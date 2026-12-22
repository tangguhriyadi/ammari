import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { mediaVideos, type MediaVideoOwnerKind, type MediaVideoRendition, type MediaVideoStatus } from "@ammari/db/schema";
import type { VideoUploadTarget } from "@ammari/storage";
import { ActionError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database } from "@/lib/db";
import { lockProductForUpdate } from "@/lib/products/db";
import { getStorageClient, getStorageKeyPrefix } from "@/lib/storage";
import { processUploadedImage } from "@/lib/products/image-processing";
import { buildVideoObjectKey, buildVideoPosterKey, buildVideoSourceKey, buildVideoStorageKey, posterObjectKeys, POSTER_WEBP_SIZES } from "./keys";
import { applyVideoEvent } from "./processor";
import { getVideoSourceStorage, renderPoster } from "./runtime";
import { MAX_PRODUCT_VIDEOS, type VideoUploadValidation } from "./validation";

// Admin-side writes for videos (docs/plans/hero-carousel-and-product-video.md §3). Status changes
// go through applyVideoEvent (conditional on the expected status), never read-then-write.

/** How long the browser has to start the PUT. */
const UPLOAD_URL_TTL_SECONDS = 15 * 60;

export type VideoOwner = { kind: "product"; productId: string } | { kind: "hero" } | { kind: "home_video" };

export interface AdminVideoRow {
  id: string;
  ownerKind: MediaVideoOwnerKind;
  productId: string | null;
  status: MediaVideoStatus;
  failureReason: string | null;
  sortOrder: number;
  posterUrl: string | null;
  durationMs: number | null;
  createdAt: Date;
}

const ADMIN_COLUMNS = {
  id: mediaVideos.id,
  ownerKind: mediaVideos.ownerKind,
  productId: mediaVideos.productId,
  status: mediaVideos.status,
  failureReason: mediaVideos.failureReason,
  sortOrder: mediaVideos.sortOrder,
  posterStorageKey: mediaVideos.posterStorageKey,
  durationMs: mediaVideos.durationMs,
  createdAt: mediaVideos.createdAt,
};

function toAdminRow(row: { posterStorageKey: string | null } & Omit<AdminVideoRow, "posterUrl">): AdminVideoRow {
  const { posterStorageKey, ...rest } = row;
  return { ...rest, posterUrl: posterStorageKey ? getStorageClient().publicUrl(`${posterStorageKey}/400.webp`) : null };
}

export interface StartedVideoUpload {
  videoId: string;
  upload: VideoUploadTarget;
}

/** Creates the row (status `uploading`) and a presigned PUT for the private bucket. For a product,
 * the 3-video limit is enforced inside the insert while the product row is locked, so two
 * concurrent uploads can never both slip past it. Failed videos do not count. */
export async function startVideoUpload(
  owner: VideoOwner,
  file: Extract<VideoUploadValidation, { ok: true }>,
  actorStaffUserId: string | null,
  db: Database = defaultDb,
): Promise<StartedVideoUpload> {
  const videoId = randomUUID();
  const sourceKey = buildVideoSourceKey({ keyPrefix: getStorageKeyPrefix(), videoId, extension: file.extension });
  await db.transaction(async (tx) => {
    if (owner.kind === "product") {
      const product = await lockProductForUpdate(tx, owner.productId);
      if (!product) throw new ActionError("Produk tidak ditemukan.");
      const inserted = await tx.execute<{ id: string }>(sql`
        insert into media_videos (id, owner_kind, product_id, sort_order, source_key, source_content_type, source_bytes, created_by_staff_user_id)
        select ${videoId}::uuid, 'product', ${owner.productId}::uuid,
               (select count(*)::int from product_images where product_id = ${owner.productId}::uuid and fabric_color_id is null),
               ${sourceKey}, ${file.contentType}, ${file.bytes}, ${actorStaffUserId}::uuid
        where (select count(*) from media_videos where product_id = ${owner.productId}::uuid and status <> 'failed') < ${MAX_PRODUCT_VIDEOS}
        returning id`);
      if (inserted.length === 0) throw new ActionError(`Maksimal ${MAX_PRODUCT_VIDEOS} video per produk. Hapus video lain dulu.`);
    } else {
      await tx.insert(mediaVideos).values({
        id: videoId,
        ownerKind: owner.kind,
        sourceKey,
        sourceContentType: file.contentType,
        sourceBytes: file.bytes,
        createdByStaffUserId: actorStaffUserId,
      });
    }
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "create",
      entityType: "media_video",
      entityId: videoId,
      after: { owner, bytes: file.bytes, contentType: file.contentType },
    });
  });
  try {
    const upload = await getVideoSourceStorage().createUploadUrl(sourceKey, {
      contentType: file.contentType,
      contentLength: file.bytes,
      expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
      videoId,
    });
    return { videoId, upload };
  } catch (error) {
    // No URL, no upload: don't leave a row holding one of the product's 3 places for 24 hours.
    await db.delete(mediaVideos).where(and(eq(mediaVideos.id, videoId), eq(mediaVideos.status, "uploading")));
    console.error("[videos] presigning the upload failed", { videoId, error: error instanceof Error ? error.message : String(error) });
    throw new ActionError("Penyimpanan video belum siap. Coba lagi nanti.");
  }
}

export async function getVideoOwner(videoId: string, db: Database = defaultDb): Promise<{ ownerKind: MediaVideoOwnerKind; productId: string | null; status: MediaVideoStatus; sourceKey: string; sourceBytes: number } | null> {
  const [row] = await db
    .select({ ownerKind: mediaVideos.ownerKind, productId: mediaVideos.productId, status: mediaVideos.status, sourceKey: mediaVideos.sourceKey, sourceBytes: mediaVideos.sourceBytes })
    .from(mediaVideos)
    .where(eq(mediaVideos.id, videoId))
    .limit(1);
  return row ?? null;
}

/** The browser says the PUT finished: the stored object must exist with exactly the declared size. */
export async function completeVideoUpload(videoId: string, db: Database = defaultDb): Promise<void> {
  const video = await getVideoOwner(videoId, db);
  if (!video) throw new ActionError("Video tidak ditemukan.");
  if (video.status !== "uploading") return; // a double click / retry: already queued
  const stored = await getVideoSourceStorage().head(video.sourceKey);
  if (!stored) throw new ActionError("Unggahan video belum sampai. Coba unggah ulang.");
  if (stored.bytes !== video.sourceBytes) throw new ActionError("Unggahan video tidak lengkap. Coba unggah ulang.");
  await applyVideoEvent(db, videoId, "uploading", { type: "uploadCompleted" });
}

export async function listProductVideos(productId: string, db: Database = defaultDb): Promise<AdminVideoRow[]> {
  const rows = await db
    .select(ADMIN_COLUMNS)
    .from(mediaVideos)
    .where(eq(mediaVideos.productId, productId))
    .orderBy(asc(mediaVideos.sortOrder), asc(mediaVideos.createdAt));
  return rows.map(toAdminRow);
}

export async function listVideosByIds(ids: readonly string[], db: Database = defaultDb): Promise<AdminVideoRow[]> {
  if (ids.length === 0) return [];
  const rows = await db.select(ADMIN_COLUMNS).from(mediaVideos).where(inArray(mediaVideos.id, [...ids]));
  return rows.map(toAdminRow);
}

/** DB first, storage second: the row goes, then its public objects and its source (best effort,
 * logged). */
export async function deleteVideo(videoId: string, actorStaffUserId: string | null, db: Database = defaultDb): Promise<void> {
  const deleted = await db.transaction(async (tx) => {
    const [row] = await tx.delete(mediaVideos).where(eq(mediaVideos.id, videoId)).returning();
    if (!row) throw new ActionError("Video tidak ditemukan.");
    await writeAuditLog(tx, { actorStaffUserId, action: "delete", entityType: "media_video", entityId: videoId, before: { ownerKind: row.ownerKind, productId: row.productId, status: row.status } });
    return row;
  });
  const storage = getStorageClient();
  const keys = [
    ...(deleted.storageKey ? (deleted.renditions as MediaVideoRendition[]).map((rendition) => buildVideoObjectKey(deleted.storageKey!, rendition.file)) : []),
    ...(deleted.posterStorageKey ? posterObjectKeys(deleted.posterStorageKey) : []),
  ];
  const results = await Promise.allSettled([...keys.map((key) => storage.delete(key)), getVideoSourceStorage().delete(deleted.sourceKey)]);
  const failures = results.filter((result) => result.status === "rejected").length;
  if (failures > 0) console.warn("[videos] some objects were not deleted", { videoId, failures });
}

/** "Posisi" of a product video: how many general photos come before it (0 = first in the gallery). */
export async function setProductVideoPosition(videoId: string, position: number, actorStaffUserId: string | null, db: Database = defaultDb): Promise<void> {
  if (!Number.isInteger(position) || position < 0 || position > 1000) throw new ActionError("Posisi tidak valid.");
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(mediaVideos)
      .set({ sortOrder: position })
      .where(and(eq(mediaVideos.id, videoId), eq(mediaVideos.ownerKind, "product")))
      .returning({ id: mediaVideos.id });
    if (!row) throw new ActionError("Video tidak ditemukan.");
    await writeAuditLog(tx, { actorStaffUserId, action: "reorder", entityType: "media_video", entityId: videoId, after: { position } });
  });
}

/** "Coba lagi" on a failed video whose source is still stored. */
export async function retryVideo(videoId: string, db: Database = defaultDb): Promise<void> {
  const video = await getVideoOwner(videoId, db);
  if (!video) throw new ActionError("Video tidak ditemukan.");
  if (video.status !== "failed") return;
  if (!(await getVideoSourceStorage().head(video.sourceKey))) throw new ActionError("File asli video sudah tidak ada. Hapus lalu unggah ulang.");
  await db.transaction(async (tx) => {
    // A failed video does not count toward a product's 3; bringing it back must not exceed them.
    // Same lock + conditional write as startVideoUpload, so concurrent retries/uploads can't race.
    if (video.productId) {
      await lockProductForUpdate(tx, video.productId);
      const [{ active }] = (await tx.execute<{ active: number }>(sql`
        select count(*)::int as active from media_videos where product_id = ${video.productId}::uuid and status <> 'failed'`)) as unknown as [{ active: number }];
      if (active >= MAX_PRODUCT_VIDEOS) throw new ActionError(`Maksimal ${MAX_PRODUCT_VIDEOS} video per produk. Hapus video lain dulu.`);
    }
    const changed = await applyVideoEvent(tx, videoId, "failed", { type: "retryRequested" }, undefined, { attempts: 0 });
    if (!changed) throw new ActionError("Status video berubah. Muat ulang halaman.");
  });
}

/** Replaces the poster with an uploaded image (same validation as product photos). New key, then
 * the old poster objects are deleted after the row points at the new one. */
export async function replaceVideoPoster(videoId: string, image: Buffer, actorStaffUserId: string | null, db: Database = defaultDb): Promise<void> {
  const [video] = await db.select({ id: mediaVideos.id, posterStorageKey: mediaVideos.posterStorageKey }).from(mediaVideos).where(eq(mediaVideos.id, videoId)).limit(1);
  if (!video) throw new ActionError("Video tidak ditemukan.");
  const processed = await processUploadedImage(image); // validates type/size/pixels, strips metadata
  const poster = await renderPoster(processed.sizes[1600]);
  const posterKey = buildVideoPosterKey(buildVideoStorageKey({ keyPrefix: getStorageKeyPrefix(), videoId }), randomUUID().slice(0, 8));
  const storage = getStorageClient();
  const written: string[] = [];
  try {
    for (const [file, body] of Object.entries(poster.files)) {
      const key = `${posterKey}/${file}`;
      await storage.put(key, body, file.endsWith(".jpg") ? "image/jpeg" : "image/webp");
      written.push(key);
    }
  } catch {
    await Promise.allSettled(written.map((key) => storage.delete(key)));
    throw new ActionError("Gagal mengunggah poster ke penyimpanan. Coba lagi.");
  }
  const previous = await db.transaction(async (tx) => {
    const [before] = await tx.select({ posterStorageKey: mediaVideos.posterStorageKey }).from(mediaVideos).where(eq(mediaVideos.id, videoId)).for("update");
    if (!before) return null;
    await tx
      .update(mediaVideos)
      .set({ posterStorageKey: posterKey, posterWidth: poster.width, posterHeight: poster.height, posterIsCustom: true })
      .where(eq(mediaVideos.id, videoId));
    await writeAuditLog(tx, { actorStaffUserId, action: "update", entityType: "media_video", entityId: videoId, before: { posterStorageKey: before.posterStorageKey }, after: { posterStorageKey: posterKey } });
    return before;
  });
  if (!previous) {
    await Promise.allSettled(written.map((key) => storage.delete(key)));
    throw new ActionError("Video tidak ditemukan.");
  }
  if (previous.posterStorageKey) await Promise.allSettled(posterObjectKeys(previous.posterStorageKey).map((key) => storage.delete(key)));
}

/** Where each homepage section stores its video references: the section row key and the JSON
 * path of the objects carrying `videoId`. */
const SECTION_VIDEO_REFERENCES = {
  hero: { sectionKey: "hero", path: "$.slides[*].media ? (@.videoId == $id)" },
  home_video: { sectionKey: "video", path: "$.videos[*] ? (@.videoId == $id)" },
} as const;
export type SectionVideoOwnerKind = keyof typeof SECTION_VIDEO_REFERENCES;

/** Deletes a homepage section's videos (hero slides, or the "Video" section) referenced by neither
 * that section's draft nor its published content (after a save or publish). One transaction that
 * first locks the section row (its save and publish take the same lock before they validate or
 * write), then deletes with the reference check in the same statement: never a read-then-delete
 * that could remove a video a concurrent save just started using. Storage objects go after the
 * commit. */
export async function deleteUnreferencedSectionVideos(kind: SectionVideoOwnerKind, actorStaffUserId: string | null, db: Database = defaultDb): Promise<void> {
  const { sectionKey, path } = SECTION_VIDEO_REFERENCES[kind];
  const deleted = await db.transaction(async (tx) => {
    await tx.execute(sql`select id from storefront_homepage_sections where key = ${sectionKey} for update`);
    const rows = await tx.execute<{ id: string; storage_key: string | null; renditions: MediaVideoRendition[]; poster_storage_key: string | null; source_key: string }>(sql`
      delete from media_videos v
      where v.owner_kind = ${kind}
        and v.status <> 'uploading'
        -- An hour of grace: a video uploaded in another tab whose form is not saved yet is left alone.
        and v.created_at < now() - interval '1 hour'
        and not exists (
          select 1 from storefront_homepage_sections s
          where s.key = ${sectionKey}
            and (jsonb_path_exists(s.draft_content, ${path}::jsonpath, jsonb_build_object('id', v.id::text))
              or jsonb_path_exists(coalesce(s.published_content, '{}'::jsonb), ${path}::jsonpath, jsonb_build_object('id', v.id::text)))
        )
      returning v.id, v.storage_key, v.renditions, v.poster_storage_key, v.source_key`);
    for (const row of rows) {
      await writeAuditLog(tx, { actorStaffUserId, action: "delete", entityType: "media_video", entityId: row.id, before: { ownerKind: kind, reason: "unreferenced" } });
    }
    return [...rows];
  });
  const storage = getStorageClient();
  for (const row of deleted) {
    const keys = [
      ...(row.storage_key ? row.renditions.map((rendition) => buildVideoObjectKey(row.storage_key!, rendition.file)) : []),
      ...(row.poster_storage_key ? posterObjectKeys(row.poster_storage_key) : []),
    ];
    const results = await Promise.allSettled([...keys.map((key) => storage.delete(key)), getVideoSourceStorage().delete(row.source_key)]);
    if (results.some((result) => result.status === "rejected")) console.warn("[videos] some section video objects were not deleted", { videoId: row.id, kind });
  }
}

export { POSTER_WEBP_SIZES };
