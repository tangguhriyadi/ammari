import { existsSync } from "node:fs";

// A ready product video row straight in ammari_e2e (the admin e2e server has no ffmpeg worker),
// for video-poster.spec.ts. Same fail-closed guards as midtrans-payout-seed.ts: local host only,
// and the connected database must really be ammari_e2e.

function e2eDatabaseUrl(): string {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error(`Refusing to seed e2e videos on "${url.hostname}"`);
  return url.toString();
}

export async function insertReadyProductVideo(productId: string): Promise<string> {
  // Set before the first @ammari/db import: its client reads DATABASE_URL when the module is evaluated.
  process.env.DATABASE_URL = e2eDatabaseUrl();
  const { db } = await import("@ammari/db");
  const { mediaVideos } = await import("@ammari/db/schema");
  const { sql } = await import("drizzle-orm");
  const [{ name } = { name: "" }] = (await db.execute(sql`select current_database() as name`)) as unknown as { name: string }[];
  if (name !== "ammari_e2e") throw new Error(`Refusing to seed e2e videos into "${name}"`);
  const id = crypto.randomUUID();
  await db.insert(mediaVideos).values({
    id,
    ownerKind: "product",
    productId,
    status: "ready",
    sourceKey: `e2e/video-sources/${id}/source.mp4`,
    sourceContentType: "video/mp4",
    sourceBytes: 1000,
    storageKey: `e2e/videos/${id}`,
    renditions: [{ file: "720.mp4", mime: "video/mp4", width: 720, height: 1280, bytes: 1000 }],
    posterStorageKey: `e2e/videos/${id}/poster-seed`,
    posterWidth: 1080,
    posterHeight: 1920,
    durationMs: 9000,
    width: 1080,
    height: 1920,
    readyAt: new Date(),
  });
  return id;
}
