import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import sharp from "sharp";
import { createVideoSourceStorageFromEnv, type VideoSourceStorage } from "@ammari/storage";
import { eq } from "drizzle-orm";
import { mediaVideos, products } from "@ammari/db/schema";
import { defaultDb } from "@/lib/db";
import { revalidateHomepage, revalidateProductSlug } from "@/lib/revalidate";
import { getStorageClient, getStorageKeyPrefix } from "@/lib/storage";
import { selectRenditions } from "./ffmpeg-args";
import { POSTER_JPEG_FILE, POSTER_WEBP_SIZES } from "./keys";
import { FfmpegError, type FfmpegRunner, type RenderedPoster, type VideoJobDeps } from "./processor";

// Real side effects for the video job (processor.ts stays dependency-injected for tests).

/** Hard stop for one ffmpeg run: a 60 s clip at these settings takes a few minutes at most. */
const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;
const FFPROBE_TIMEOUT_MS = 60 * 1000;
/** Lower CPU priority than the admin server itself (Linux only; `nice` is in every Debian image). */
const NICE = ["nice", "-n", "10"];

function runProcess(command: string, args: string[], timeoutMs: number, captureStdout: boolean): Promise<string> {
  const useNice = process.platform === "linux";
  const [bin, ...rest] = useNice ? [...NICE, command, ...args] : [command, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(bin!, rest, { stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      // Keep only the tail: ffmpeg's progress output is long and the reason is at the end.
      stderr = (stderr + chunk.toString("utf8")).slice(-4000);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new FfmpegError(`${command} could not start: ${error.message}`, false, true));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve(stdout);
      reject(new FfmpegError(`${command} exited with ${signal ?? code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`, signal !== null));
    });
  });
}

export const realFfmpeg: FfmpegRunner = {
  probe: (args) => runProcess("ffprobe", args, FFPROBE_TIMEOUT_MS, true),
  run: async (args) => {
    await runProcess("ffmpeg", args, FFMPEG_TIMEOUT_MS, false);
  },
};

/** Poster files from one PNG frame (or an uploaded image): WebP at the product image widths plus a
 * 1600 JPEG for JSON-LD thumbnailUrl and crawlers that skip WebP. Metadata stripped (sharp default). */
export async function renderPoster(source: Buffer): Promise<RenderedPoster> {
  const base = sharp(source, { limitInputPixels: 40_000_000, failOn: "error" }).rotate();
  const { data, info } = await base.toBuffer({ resolveWithObject: true });
  const files: Record<string, Buffer> = {};
  for (const size of POSTER_WEBP_SIZES) {
    files[`${size}.webp`] = await sharp(data).resize({ width: size, height: size, fit: "inside", withoutEnlargement: true }).webp().toBuffer();
  }
  files[POSTER_JPEG_FILE] = await sharp(data)
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82, mozjpeg: true, progressive: true })
    .toBuffer();
  return { width: info.width, height: info.height, files };
}

const GLOBAL_KEY = Symbol.for("ammari.admin.videoSourceStorage");
type GlobalWithSources = typeof globalThis & { [GLOBAL_KEY]?: VideoSourceStorage };
const store = globalThis as GlobalWithSources;

/** Same driver choice as the private proofs storage (PRIVATE_STORAGE_DRIVER), files under the
 * git- and docker-ignored apps/admin/.private-storage/ for local dev and e2e. */
export function getVideoSourceStorage(): VideoSourceStorage {
  const existing = store[GLOBAL_KEY];
  if (existing) return existing;
  const sources = createVideoSourceStorageFromEnv(process.env, { fsRootDir: path.join(process.cwd(), ".private-storage") });
  store[GLOBAL_KEY] = sources;
  return sources;
}

export function __setVideoSourceStorageForTests(sources: VideoSourceStorage | undefined): void {
  store[GLOBAL_KEY] = sources;
}

export function getVideoJobDeps(): VideoJobDeps {
  return {
    db: defaultDb,
    storage: getStorageClient(),
    sources: getVideoSourceStorage(),
    ffmpeg: realFfmpeg,
    renderPoster,
    keyPrefix: getStorageKeyPrefix(),
    renditions: selectRenditions({ VIDEO_WEBM: process.env.VIDEO_WEBM }),
    scratchDir: process.env.VIDEO_SCRATCH_DIR?.trim() || undefined,
    onReady: async (videoId) => {
      const [row] = await defaultDb
        .select({ productId: mediaVideos.productId })
        .from(mediaVideos)
        .where(eq(mediaVideos.id, videoId))
        .limit(1);
      await revalidateVideoOwner(row?.productId ?? null);
    },
  };
}

/** Refreshes the storefront page a video shows on: the product page, or the homepage for a hero
 * video (a hero video only shows once published, but the poster/ready state changes what renders). */
export async function revalidateVideoOwner(productId: string | null): Promise<void> {
  if (!productId) {
    await revalidateHomepage();
    return;
  }
  const [product] = await defaultDb.select({ slug: products.slug }).from(products).where(eq(products.id, productId)).limit(1);
  if (product?.slug) await revalidateProductSlug(product.slug);
}

/** This process transcodes: the `video-worker` service (VIDEO_WORKER=on), or local development and
 * tests, where no worker container exists. */
export function isVideoWorker(): boolean {
  if (process.env.VIDEO_WORKER?.trim() === "on") return true;
  return process.env.NODE_ENV !== "production" && !process.env.VIDEO_WORKER_URL?.trim();
}

/** Starts a queue run without waiting for it: a POST to the worker when VIDEO_WORKER_URL is set
 * (deployed), in-process when this process is itself allowed to transcode (local dev). The cron
 * service's minute tick is the backstop either way, so a failed kick only delays processing. */
export async function kickVideoQueue(): Promise<void> {
  const workerUrl = process.env.VIDEO_WORKER_URL?.trim();
  if (workerUrl) {
    const secret = process.env.INTERNAL_CRON_SECRET?.trim();
    if (!secret) {
      console.warn("[videos] INTERNAL_CRON_SECRET not set: the worker picks the video up on its next cron run");
      return;
    }
    try {
      // Only long enough to hand the request over: the worker route keeps running after we hang up.
      await fetch(new URL("/api/internal/videos/process", workerUrl), {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(3000),
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "TimeoutError")) {
        console.warn("[videos] could not reach the video worker; its cron run picks the video up", { error: String(error) });
      }
    }
    return;
  }
  if (!isVideoWorker()) {
    console.error("[videos] VIDEO_WORKER_URL is not set in production: only the cron run will process videos");
    return;
  }
  const { runVideoQueue } = await import("./processor");
  const summary = await runVideoQueue(getVideoJobDeps());
  if (summary.processed > 0) console.info("[videos] in-process queue run", summary);
}
