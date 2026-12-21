import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { mediaVideos, type MediaVideoRendition, type MediaVideoStatus } from "@ammari/db/schema";
import { VideoSourceNotFoundError, type StorageClient, type VideoSourceStorage } from "@ammari/storage";
import type { Database } from "@/lib/db";
import { ffprobeArgs, inputFormatForKey, outputDimensions, posterFrameArgs, transcodeArgs, type RenditionSpec } from "./ffmpeg-args";
import { buildVideoObjectKey, buildVideoPosterKey, buildVideoStorageKey, POSTER_JPEG_FILE } from "./keys";
import { parseProbe, VideoProbeError } from "./probe";
import { ABANDONED_UPLOAD_MS, MAX_PROCESSING_ATTEMPTS, nextVideoState, PROCESSING_LEASE_MS, type VideoEvent } from "./state";
import { MAX_VIDEO_BYTES, validateVideoDuration } from "./validation";

// The video transcode job (docs/plans/hero-carousel-and-product-video.md §3.2-3.3). Runs in the
// admin container, triggered by the cron service (POST /api/internal/videos/process) and by
// `after()` once an upload completes. Never inside a user request. Every dependency with a side
// effect (ffmpeg, storage, poster encoding) is injected so the whole job runs in unit tests with
// stubs.

export class FfmpegError extends Error {
  constructor(
    message: string,
    /** Killed by a signal (OOM killer, timeout): worth retrying. */
    readonly killed: boolean,
    /** The binary could not start at all (missing from the image): a server problem, never the
     * file's fault, so retried rather than failing the video as unreadable. */
    readonly spawnFailed = false,
  ) {
    super(message);
    this.name = "FfmpegError";
  }
}

export interface FfmpegRunner {
  /** Returns ffprobe's JSON stdout. Throws FfmpegError. */
  probe(args: string[]): Promise<string>;
  /** Runs ffmpeg to completion. Throws FfmpegError. */
  run(args: string[]): Promise<void>;
}

export interface RenderedPoster {
  width: number;
  height: number;
  /** File name inside the poster prefix -> bytes (400/800/1600.webp, 1600.jpg). */
  files: Record<string, Buffer>;
}

export interface VideoJobDeps {
  db: Database;
  storage: StorageClient;
  sources: VideoSourceStorage;
  ffmpeg: FfmpegRunner;
  renderPoster(png: Buffer): Promise<RenderedPoster>;
  keyPrefix: string;
  renditions: readonly RenditionSpec[];
  /** Where a job's temp files go (the source, renditions, poster frame); the OS temp dir when
   * unset. The deployed worker points this at a disk-backed volume, because its root filesystem
   * is read-only and a tmpfs would count the up-to-300 MB source against its memory cap. */
  scratchDir?: string;
  now?: () => Date;
  /** Called after a video became ready (storefront revalidation). Failures are logged, never fatal. */
  onReady?: (videoId: string) => Promise<void>;
  log?: Pick<Console, "info" | "warn" | "error">;
}

export interface ClaimedVideo {
  id: string;
  sourceKey: string;
  attempts: number;
  processingStartedAt: Date;
}

/** Permanent problems with the file itself: no point retrying. */
class PermanentVideoError extends Error {}

const MAX_SOURCE_EDGE = 4096;

const ADVISORY_NAMESPACE = 72_810_313; // distinct from the web cron lock (72_810_312)
const ADVISORY_KEY = 1;

/** Applies `event` to the row if (and only if) it is still in `expected` status and, for the job's
 * own writes, still holds the lease it claimed (`fence`). Returns whether a row changed. */
export async function applyVideoEvent(
  db: Database,
  videoId: string,
  expected: MediaVideoStatus,
  event: VideoEvent,
  fence?: Date,
  extra: PgUpdateSetSource<typeof mediaVideos> = {},
): Promise<boolean> {
  const transition = nextVideoState(expected, event);
  if (!transition.ok) return false;
  const conditions = [eq(mediaVideos.id, videoId), eq(mediaVideos.status, expected)];
  if (fence) conditions.push(eq(mediaVideos.processingStartedAt, fence));
  const rows = await db
    .update(mediaVideos)
    .set({
      ...extra,
      status: transition.status,
      failureReason: transition.failureReason,
      ...(transition.clearLease ? { processingStartedAt: null } : {}),
    })
    .where(and(...conditions))
    .returning({ id: mediaVideos.id });
  return rows.length > 0;
}

/** Claims the oldest processing video whose lease is free or expired, atomically
 * (FOR UPDATE SKIP LOCKED inside a single UPDATE). */
export async function claimNextVideo(db: Database, now: Date): Promise<ClaimedVideo | null> {
  const leaseCutoff = new Date(now.getTime() - PROCESSING_LEASE_MS);
  const rows = await db.execute<{ id: string; source_key: string; attempts: number; processing_started_at: string | Date }>(sql`
    update media_videos set processing_started_at = ${now.toISOString()}::timestamptz, attempts = attempts + 1
    where id = (
      select id from media_videos
      where status = 'processing'
        and (processing_started_at is null or processing_started_at < ${leaseCutoff.toISOString()}::timestamptz)
        and attempts < ${MAX_PROCESSING_ATTEMPTS}
      order by created_at
      limit 1
      for update skip locked
    )
    returning id, source_key, attempts, processing_started_at`);
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, sourceKey: row.source_key, attempts: row.attempts, processingStartedAt: new Date(row.processing_started_at) };
}

/** A processing row whose last lease expired on its final attempt never gets claimed again;
 * fail it so the admin sees it. Uploads never completed after 24 h are failed too. */
export async function failStuckVideos(db: Database, now: Date): Promise<number> {
  const leaseCutoff = new Date(now.getTime() - PROCESSING_LEASE_MS);
  const uploadCutoff = new Date(now.getTime() - ABANDONED_UPLOAD_MS);
  const exhausted = nextVideoState("processing", { type: "transientError", attempts: MAX_PROCESSING_ATTEMPTS });
  const abandoned = nextVideoState("uploading", { type: "uploadAbandoned" });
  if (!exhausted.ok || !abandoned.ok) throw new Error("video state machine refused a reaper transition");
  const stuck = await db.execute<{ id: string }>(sql`
    update media_videos set status = 'failed', failure_reason = ${exhausted.failureReason}, processing_started_at = null
    where status = 'processing' and attempts >= ${MAX_PROCESSING_ATTEMPTS}
      and (processing_started_at is null or processing_started_at < ${leaseCutoff.toISOString()}::timestamptz)
    returning id`);
  const stale = await db.execute<{ id: string }>(sql`
    update media_videos set status = 'failed', failure_reason = ${abandoned.failureReason}
    where status = 'uploading' and created_at < ${uploadCutoff.toISOString()}::timestamptz
    returning id`);
  return stuck.length + stale.length;
}

/** Processes one claimed video end to end. Never throws for a problem with the video itself: the
 * outcome is written to the row. */
export async function processClaimedVideo(claim: ClaimedVideo, deps: VideoJobDeps): Promise<"ready" | "failed" | "retry" | "lost"> {
  const log = deps.log ?? console;
  const started = Date.now();
  const workDir = await mkdtemp(path.join(deps.scratchDir ?? tmpdir(), "ammari-video-"));
  const storageKey = buildVideoStorageKey({ keyPrefix: deps.keyPrefix, videoId: claim.id });
  const written: string[] = [];
  try {
    const input = path.join(workDir, "source");
    const format = inputFormatForKey(claim.sourceKey);
    try {
      await deps.sources.downloadToFile(claim.sourceKey, input);
    } catch (error) {
      if (error instanceof VideoSourceNotFoundError) throw new PermanentVideoError("File video tidak ditemukan. Unggah ulang.");
      throw error;
    }
    if ((await stat(input)).size > MAX_VIDEO_BYTES) throw new PermanentVideoError("Ukuran video maksimal 300 MB.");

    let probed;
    try {
      probed = parseProbe(await deps.ffmpeg.probe(ffprobeArgs(input, format)));
    } catch (error) {
      if (error instanceof VideoProbeError) throw new PermanentVideoError(error.reason);
      if (error instanceof FfmpegError && !error.killed && !error.spawnFailed) throw new PermanentVideoError("File bukan video yang bisa dibaca.");
      throw error;
    }
    const durationError = validateVideoDuration(probed.durationMs);
    if (durationError) throw new PermanentVideoError(durationError);
    // An 8K/16K source would only exhaust the worker before failing; no phone shoots above 4K.
    if (Math.max(probed.width, probed.height) > MAX_SOURCE_EDGE) throw new PermanentVideoError("Resolusi video maksimal 4K (4096 piksel).");

    const renditions: MediaVideoRendition[] = [];
    for (const spec of deps.renditions) {
      const output = path.join(workDir, spec.file);
      const t0 = Date.now();
      await deps.ffmpeg.run(transcodeArgs(spec, input, output, probed, format));
      const body = await readFile(output);
      const key = buildVideoObjectKey(storageKey, spec.file);
      await deps.storage.put(key, body, spec.mime);
      written.push(key);
      const dims = outputDimensions(probed.width, probed.height, spec.shortEdge);
      renditions.push({ file: spec.file, mime: spec.mime, width: dims.width, height: dims.height, bytes: body.length });
      log.info("[videos] rendition", { videoId: claim.id, file: spec.file, bytes: body.length, ms: Date.now() - t0 });
    }

    const framePath = path.join(workDir, "poster.png");
    await deps.ffmpeg.run(posterFrameArgs(input, framePath, probed.durationMs, format));
    const poster = await deps.renderPoster(await readFile(framePath));
    const posterKey = buildVideoPosterKey(storageKey, randomUUID().slice(0, 8));
    for (const [file, body] of Object.entries(poster.files)) {
      const key = `${posterKey}/${file}`;
      await deps.storage.put(key, body, file.endsWith(".jpg") ? "image/jpeg" : "image/webp");
      written.push(key);
    }

    // Keeps a custom poster the admin uploaded while this was processing.
    const updated = await applyVideoEvent(deps.db, claim.id, "processing", { type: "transcoded" }, claim.processingStartedAt, {
      storageKey,
      renditions,
      durationMs: probed.durationMs,
      width: probed.width,
      height: probed.height,
      posterStorageKey: sql`coalesce(case when ${mediaVideos.posterIsCustom} then ${mediaVideos.posterStorageKey} end, ${posterKey})`,
      posterWidth: sql`case when ${mediaVideos.posterIsCustom} and ${mediaVideos.posterStorageKey} is not null then ${mediaVideos.posterWidth} else ${poster.width} end`,
      posterHeight: sql`case when ${mediaVideos.posterIsCustom} and ${mediaVideos.posterStorageKey} is not null then ${mediaVideos.posterHeight} else ${poster.height} end`,
      readyAt: deps.now?.() ?? new Date(),
    });
    if (updated) {
      // A custom poster uploaded while this ran was kept: this run's auto poster is unreferenced.
      const [row] = await deps.db.select({ posterStorageKey: mediaVideos.posterStorageKey }).from(mediaVideos).where(eq(mediaVideos.id, claim.id));
      if (row && row.posterStorageKey !== posterKey) {
        await Promise.allSettled(written.filter((key) => key.startsWith(`${posterKey}/`)).map((key) => deps.storage.delete(key)));
      }
    }
    if (!updated) {
      // Lost the lease (another run took over) or the row was deleted: our objects are orphans.
      log.warn("[videos] result discarded: lease lost or video deleted", { videoId: claim.id });
      // Rendition keys are deterministic: if a newer run already made the row ready, they are ITS
      // files now. Only this run's own (random-key) poster is surely ours then.
      const [current] = await deps.db.select({ status: mediaVideos.status }).from(mediaVideos).where(eq(mediaVideos.id, claim.id));
      const ours = current?.status === "ready" ? written.filter((key) => key.startsWith(`${posterKey}/`)) : written;
      await Promise.allSettled(ours.map((key) => deps.storage.delete(key)));
      return "lost";
    }
    log.info("[videos] ready", { videoId: claim.id, ms: Date.now() - started, durationMs: probed.durationMs });
    try {
      await deps.onReady?.(claim.id);
    } catch (error) {
      log.warn("[videos] storefront revalidation after ready failed", { videoId: claim.id, error: String(error) });
    }
    try {
      await deps.sources.delete(claim.sourceKey);
    } catch (error) {
      log.warn("[videos] source not deleted (left for the bucket lifecycle rule)", { videoId: claim.id, error: String(error) });
    }
    return "ready";
  } catch (error) {
    await Promise.allSettled(written.map((key) => deps.storage.delete(key)));
    if (error instanceof PermanentVideoError) {
      await applyVideoEvent(deps.db, claim.id, "processing", { type: "permanentError", reason: error.message }, claim.processingStartedAt);
      log.warn("[videos] failed", { videoId: claim.id, reason: error.message });
      return "failed";
    }
    const changed = await applyVideoEvent(deps.db, claim.id, "processing", { type: "transientError", attempts: claim.attempts }, claim.processingStartedAt);
    log.error("[videos] attempt failed", { videoId: claim.id, attempts: claim.attempts, error: error instanceof Error ? error.message : String(error) });
    if (!changed) return "lost";
    return claim.attempts >= MAX_PROCESSING_ATTEMPTS ? "failed" : "retry";
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export interface VideoQueueSummary {
  ran: boolean;
  processed: number;
  ready: number;
  failed: number;
  reaped: number;
}

/** Runs the queue: one video at a time per database (advisory lock, never waits for it), until it
 * is empty or `budgetMs` has passed. */
export async function runVideoQueue(deps: VideoJobDeps, budgetMs = 8 * 60 * 1000): Promise<VideoQueueSummary> {
  const summary: VideoQueueSummary = { ran: false, processed: 0, ready: 0, failed: 0, reaped: 0 };
  const deadline = Date.now() + budgetMs;
  await deps.db.transaction(async (lockTx) => {
    await lockTx.execute(sql`set local idle_in_transaction_session_timeout = 0`);
    const [row] = await lockTx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${ADVISORY_NAMESPACE}::int, ${ADVISORY_KEY}::int) as locked`);
    if (!row?.locked) return;
    summary.ran = true;
    const now = () => deps.now?.() ?? new Date();
    summary.reaped = await failStuckVideos(deps.db, now());
    // Bounded: never more claims than videos that could exist in one run.
    for (let index = 0; index < 50 && Date.now() < deadline; index += 1) {
      const claim = await claimNextVideo(deps.db, now());
      if (!claim) break;
      const outcome = await processClaimedVideo(claim, deps);
      summary.processed += 1;
      if (outcome === "ready") summary.ready += 1;
      if (outcome === "failed") summary.failed += 1;
      // A transient failure is retried by the next run (next cron tick), not in a tight loop here.
      if (outcome === "retry") break;
    }
  });
  return summary;
}

export { POSTER_JPEG_FILE };
