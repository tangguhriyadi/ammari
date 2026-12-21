import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { checkIn, timestamps } from "./columns";
import { products } from "./catalog";
import { staffUsers } from "./rbac";

// ---------- Videos (docs/plans/hero-carousel-and-product-video.md §2.2, migration 0079) ----------

/** `home_video` (migration 0080): a video of the homepage "Video" section (key `video`). */
export const MEDIA_VIDEO_OWNER_KINDS = ["product", "hero", "home_video"] as const;
export type MediaVideoOwnerKind = (typeof MEDIA_VIDEO_OWNER_KINDS)[number];

/** uploading -> processing -> ready | failed (the job's state machine, apps/admin lib/videos/state.ts). */
export const MEDIA_VIDEO_STATUSES = ["uploading", "processing", "ready", "failed"] as const;
export type MediaVideoStatus = (typeof MEDIA_VIDEO_STATUSES)[number];

/** One transcoded file that exists in the public media bucket under `storage_key`. */
export interface MediaVideoRendition {
  /** File name inside `storage_key`, e.g. "720.mp4". */
  file: string;
  mime: "video/mp4" | "video/webm";
  width: number;
  height: number;
  bytes: number;
}

/** One uploaded video, for a product (PDP gallery) or a hero slide. The raw upload lives in the
 * PRIVATE bucket (`source_key`, never public); the transcoded renditions and the poster live in the
 * public media bucket under `storage_key` / `poster_storage_key`, written once (immutable caching).
 * A replaced poster gets a new key. Status moves only through conditional updates on the expected
 * current status (no read-then-write), see the plan §3.3. */
export const mediaVideos = pgTable(
  "media_videos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerKind: text("owner_kind").$type<MediaVideoOwnerKind>().notNull(),
    productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }),
    // Product videos share the GENERAL photo group's sort_order space (ties: photo first).
    sortOrder: integer("sort_order").notNull().default(0),
    status: text("status").$type<MediaVideoStatus>().notNull().default("uploading"),
    failureReason: text("failure_reason"),
    sourceKey: text("source_key").notNull().unique(),
    sourceContentType: text("source_content_type").notNull(),
    sourceBytes: bigint("source_bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key"),
    renditions: jsonb("renditions").$type<MediaVideoRendition[]>().notNull().default([]),
    posterStorageKey: text("poster_storage_key"),
    posterWidth: integer("poster_width"),
    posterHeight: integer("poster_height"),
    posterIsCustom: boolean("poster_is_custom").notNull().default(false),
    durationMs: integer("duration_ms"),
    width: integer("width"),
    height: integer("height"),
    attempts: integer("attempts").notNull().default(0),
    processingStartedAt: timestamp("processing_started_at", { withTimezone: true, mode: "date" }),
    readyAt: timestamp("ready_at", { withTimezone: true, mode: "date" }),
    createdByStaffUserId: uuid("created_by_staff_user_id").references(() => staffUsers.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (table) => [
    check("media_videos_owner_kind_check", checkIn(table.ownerKind, MEDIA_VIDEO_OWNER_KINDS)),
    check("media_videos_status_check", checkIn(table.status, MEDIA_VIDEO_STATUSES)),
    check(
      "media_videos_owner_product_check",
      sql`(${table.ownerKind} = 'product') = (${table.productId} is not null)`,
    ),
    check(
      "media_videos_failure_reason_check",
      sql`(${table.status} = 'failed') = (${table.failureReason} is not null)`,
    ),
    check(
      "media_videos_ready_check",
      sql`${table.status} <> 'ready' or (${table.storageKey} is not null and ${table.durationMs} is not null and ${table.posterStorageKey} is not null)`,
    ),
    check("media_videos_source_bytes_check", sql`${table.sourceBytes} > 0`),
    check("media_videos_attempts_check", sql`${table.attempts} >= 0`),
    check("media_videos_duration_ms_check", sql`${table.durationMs} is null or ${table.durationMs} > 0`),
    index("media_videos_product_id_sort_order_idx").on(table.productId, table.sortOrder),
    index("media_videos_pending_idx")
      .on(table.createdAt)
      .where(sql`${table.status} in ('uploading', 'processing')`),
    index("media_videos_created_by_staff_user_id_idx").on(table.createdByStaffUserId),
  ],
);
