import { writeFile } from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { withRollback } from "@ammari/db/test-utils";
import { mediaVideos } from "@ammari/db/schema";
import { InMemoryStorageClient, VideoSourceNotFoundError, type VideoSourceStorage } from "@ammari/storage";
import type { Database } from "@/lib/db";
import { RENDITIONS } from "./ffmpeg-args";
import { claimNextVideo, FfmpegError, processClaimedVideo, runVideoQueue, type FfmpegRunner, type VideoJobDeps } from "./processor";
import { RETRIES_EXHAUSTED_REASON, UPLOAD_ABANDONED_REASON } from "./state";

// The transcode job end to end against the test database, with ffmpeg, storage and the poster
// encoder stubbed (docs/plans/hero-carousel-and-product-video.md §3.3).

function probeJson(durationSeconds: number): string {
  return JSON.stringify({ format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: String(durationSeconds) }, streams: [{ codec_type: "video", width: 1080, height: 1920 }] });
}

/** ffmpeg stub: "encodes" by writing a few bytes to the output path (the last argument). */
function stubFfmpeg(options: { durationSeconds?: number; failRun?: Error } = {}): FfmpegRunner & { runs: string[][] } {
  const runs: string[][] = [];
  return {
    runs,
    probe: async () => probeJson(options.durationSeconds ?? 12),
    run: async (args) => {
      runs.push(args);
      if (options.failRun) throw options.failRun;
      await writeFile(args.at(-1)!, Buffer.from(`encoded:${args.at(-1)}`));
    },
  };
}

function stubSources(options: { missing?: boolean } = {}): VideoSourceStorage & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    createUploadUrl: async () => ({ url: "/x", headers: {} }),
    head: async () => (options.missing ? null : { bytes: 10 }),
    downloadToFile: async (key, filePath) => {
      if (options.missing) throw new VideoSourceNotFoundError(key);
      await writeFile(filePath, Buffer.from("source-bytes"));
    },
    delete: async (key) => {
      deleted.push(key);
    },
  };
}

function deps(db: Database, overrides: Partial<VideoJobDeps> = {}): VideoJobDeps & { storage: InMemoryStorageClient } {
  return {
    db,
    storage: new InMemoryStorageClient(),
    sources: stubSources(),
    ffmpeg: stubFfmpeg(),
    renderPoster: async () => ({ width: 1080, height: 1920, files: { "400.webp": Buffer.from("p4"), "800.webp": Buffer.from("p8"), "1600.webp": Buffer.from("p16"), "1600.jpg": Buffer.from("pj") } }),
    keyPrefix: "test/",
    renditions: RENDITIONS,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...overrides,
  } as VideoJobDeps & { storage: InMemoryStorageClient };
}

async function insertProcessingHeroVideo(db: Database, overrides: Partial<typeof mediaVideos.$inferInsert> = {}): Promise<string> {
  const [row] = await db
    .insert(mediaVideos)
    .values({ ownerKind: "hero", status: "processing", sourceKey: `test/video-sources/${crypto.randomUUID()}/source.mp4`, sourceContentType: "video/mp4", sourceBytes: 10, ...overrides })
    .returning({ id: mediaVideos.id });
  return row!.id;
}

async function readVideo(db: Database, id: string) {
  const [row] = await db.select().from(mediaVideos).where(eq(mediaVideos.id, id));
  return row!;
}

describe("video transcode job", () => {
  test("a processing video becomes ready: renditions and poster stored, source deleted, storefront told", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      const onReady = vi.fn(async () => undefined);
      const job = deps(db, { onReady });

      const summary = await runVideoQueue(job);
      expect(summary).toMatchObject({ ran: true, processed: 1, ready: 1, failed: 0 });

      const row = await readVideo(db, id);
      expect(row).toMatchObject({ status: "ready", failureReason: null, durationMs: 12_000, width: 1080, height: 1920, storageKey: `test/videos/${id}`, attempts: 1, processingStartedAt: null });
      expect(row.renditions.map((rendition) => [rendition.file, rendition.width, rendition.height])).toEqual([
        ["720.mp4", 720, 1280],
        ["1080.mp4", 1080, 1920],
        ["720.webm", 720, 1280],
        ["1080.webm", 1080, 1920],
      ]);
      expect(row.posterStorageKey).toMatch(new RegExp(`^test/videos/${id}/poster-[0-9a-f]{8}$`));
      const keys = [...job.storage.objects.keys()];
      expect(keys).toEqual(expect.arrayContaining([`test/videos/${id}/720.mp4`, `test/videos/${id}/1080.webm`, `${row.posterStorageKey}/1600.jpg`]));
      expect(job.storage.objects.get(`test/videos/${id}/720.mp4`)?.contentType).toBe("video/mp4");
      expect((job.sources as ReturnType<typeof stubSources>).deleted).toEqual([row.sourceKey]);
      expect(onReady).toHaveBeenCalledWith(id);
    });
  });

  test("a video longer than 60 s fails with the reason and leaves nothing in storage", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      const job = deps(db, { ffmpeg: stubFfmpeg({ durationSeconds: 75 }) });
      expect(await runVideoQueue(job)).toMatchObject({ processed: 1, failed: 1 });
      expect(await readVideo(db, id)).toMatchObject({ status: "failed", failureReason: "Durasi video maksimal 60 detik.", storageKey: null });
      expect(job.storage.objects.size).toBe(0);
    });
  });

  test("a missing source is a permanent failure", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      await runVideoQueue(deps(db, { sources: stubSources({ missing: true }) }));
      expect(await readVideo(db, id)).toMatchObject({ status: "failed", failureReason: "File video tidak ditemukan. Unggah ulang." });
    });
  });

  test("ffmpeg killed (OOM) is retried on later runs, then fails after the last attempt; partial outputs are removed", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      const job = deps(db, { ffmpeg: stubFfmpeg({ failRun: new FfmpegError("ffmpeg exited with SIGKILL", true) }) });

      await runVideoQueue(job);
      expect(await readVideo(db, id)).toMatchObject({ status: "processing", attempts: 1, processingStartedAt: null });
      await runVideoQueue(job);
      expect(await readVideo(db, id)).toMatchObject({ status: "processing", attempts: 2 });
      await runVideoQueue(job);
      expect(await readVideo(db, id)).toMatchObject({ status: "failed", attempts: 3, failureReason: RETRIES_EXHAUSTED_REASON });
      expect(job.storage.objects.size).toBe(0);
      // Nothing left to claim.
      expect(await runVideoQueue(job)).toMatchObject({ processed: 0 });
    });
  });

  test("ffprobe missing from the image (spawn failure) is a server problem: retried, never 'unreadable file'", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      const broken: FfmpegRunner = { probe: async () => Promise.reject(new FfmpegError("ffprobe could not start: ENOENT", false, true)), run: async () => undefined };
      await runVideoQueue(deps(db, { ffmpeg: broken }));
      expect(await readVideo(db, id)).toMatchObject({ status: "processing", attempts: 1, failureReason: null });
    });
  });

  test("a source above 4K is refused before any encode", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      const ffmpeg = stubFfmpeg();
      ffmpeg.probe = async () => JSON.stringify({ format: { format_name: "mov,mp4", duration: "5" }, streams: [{ codec_type: "video", width: 7680, height: 4320 }] });
      await runVideoQueue(deps(db, { ffmpeg }));
      expect(await readVideo(db, id)).toMatchObject({ status: "failed", failureReason: "Resolusi video maksimal 4K (4096 piksel)." });
      expect(ffmpeg.runs).toHaveLength(0);
    });
  });

  test("a run that lost its lease discards its result instead of overwriting the newer run", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      const claim = await claimNextVideo(db, new Date());
      expect(claim?.id).toBe(id);
      // Another run took the video over (its lease expired and was re-claimed).
      await db.update(mediaVideos).set({ processingStartedAt: new Date(Date.now() + 60_000) }).where(eq(mediaVideos.id, id));

      const job = deps(db);
      expect(await processClaimedVideo(claim!, job)).toBe("lost");
      expect(await readVideo(db, id)).toMatchObject({ status: "processing", storageKey: null });
      expect(job.storage.objects.size).toBe(0);
    });
  });

  test("a video with a live lease is not claimed twice; an expired lease is", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const id = await insertProcessingHeroVideo(db);
      const now = new Date();
      expect((await claimNextVideo(db, now))?.id).toBe(id);
      expect(await claimNextVideo(db, now)).toBeNull();
      expect((await claimNextVideo(db, new Date(now.getTime() + 21 * 60 * 1000)))?.attempts).toBe(2);
    });
  });

  test("uploads never completed within 24 h are failed by the reaper; recent ones are left alone", async () => {
    await withRollback(async (tx) => {
      const db = tx as unknown as Database;
      const stale = await insertProcessingHeroVideo(db, { status: "uploading" });
      const fresh = await insertProcessingHeroVideo(db, { status: "uploading" });
      await db.execute(sql`update media_videos set created_at = now() - interval '25 hours' where id = ${stale}`);
      const summary = await runVideoQueue(deps(db));
      expect(summary.reaped).toBe(1);
      expect(await readVideo(db, stale)).toMatchObject({ status: "failed", failureReason: UPLOAD_ABANDONED_REASON });
      expect(await readVideo(db, fresh)).toMatchObject({ status: "uploading" });
    });
  });
});
