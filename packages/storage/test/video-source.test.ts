import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { assertVideoSourceKey, createVideoSourceStorageFromEnv, FsVideoSourceStorage, S3VideoSourceStorage, VideoSourceNotFoundError } from "../src/video-source";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "video-source-test-"));
  dirs.push(dir);
  return dir;
}

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
}

describe("video source keys", () => {
  test("only keys under video-sources/ are accepted, never traversal", () => {
    expect(() => assertVideoSourceKey("local/video-sources/abc/source.mp4")).not.toThrow();
    for (const key of ["local/proofs/2026/12/x.pdf", "local/video-sources/../proofs/x", "/video-sources/a", ""]) {
      expect(() => assertVideoSourceKey(key), key).toThrow();
    }
  });
});

describe("FsVideoSourceStorage (local dev / e2e)", () => {
  test("streams an upload in, reports its size, copies it out and deletes it", async () => {
    const root = await tempDir();
    const storage = new FsVideoSourceStorage(root);
    const key = "local/video-sources/v1/source.mp4";
    expect(await storage.writeFromStream(key, streamOf("abc", "def"), 6)).toBe(6);
    expect(await storage.head(key)).toEqual({ bytes: 6 });
    const out = path.join(await tempDir(), "copy");
    await storage.downloadToFile(key, out);
    expect(await readFile(out, "utf8")).toBe("abcdef");
    await storage.delete(key);
    expect(await storage.head(key)).toBeNull();
    await expect(storage.downloadToFile(key, out)).rejects.toThrow(VideoSourceNotFoundError);
  });

  test("refuses a body larger than declared and leaves no partial file", async () => {
    const storage = new FsVideoSourceStorage(await tempDir());
    const key = "local/video-sources/v2/source.mp4";
    await expect(storage.writeFromStream(key, streamOf("abc", "def"), 4)).rejects.toThrow();
    expect(await storage.head(key)).toBeNull();
  });

  test("the upload URL is the admin's dev route for that video", async () => {
    const storage = new FsVideoSourceStorage(await tempDir());
    expect(await storage.createUploadUrl("local/video-sources/v3/source.webm", { contentType: "video/webm", videoId: "v3" })).toEqual({
      url: "/api/video-uploads/v3",
      headers: { "Content-Type": "video/webm" },
    });
  });
});

describe("S3VideoSourceStorage presigned PUT", () => {
  test("signs content-type and content-length, so the browser cannot send another size or type", async () => {
    const storage = new S3VideoSourceStorage({ endpoint: "https://acc.r2.example", region: "auto", bucket: "ammari-dev-private", accessKeyId: "AK", secretAccessKey: "SK" });
    const { url, headers } = await storage.createUploadUrl("dev/video-sources/v4/source.mp4", { contentType: "video/mp4", contentLength: 1234, expiresInSeconds: 900, videoId: "v4" });
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/ammari-dev-private/dev/video-sources/v4/source.mp4");
    expect(parsed.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(parsed.searchParams.get("X-Amz-SignedHeaders")?.split(";").sort()).toEqual(["content-length", "content-type", "host"]);
    expect(headers).toEqual({ "Content-Type": "video/mp4" });
  });
});

describe("createVideoSourceStorageFromEnv", () => {
  const s3 = { S3_ENDPOINT: "https://acc.r2.example", S3_REGION: "auto", PRIVATE_S3_ACCESS_KEY_ID: "AK", PRIVATE_S3_SECRET_ACCESS_KEY: "SK" };
  test("fs/memory only in development or test; S3 only against the -private bucket, never the media bucket", () => {
    expect(createVideoSourceStorageFromEnv({ PRIVATE_STORAGE_DRIVER: "fs", NODE_ENV: "development" }, { fsRootDir: "/tmp/x" })).toBeInstanceOf(FsVideoSourceStorage);
    expect(() => createVideoSourceStorageFromEnv({ PRIVATE_STORAGE_DRIVER: "fs", NODE_ENV: "production" }, { fsRootDir: "/tmp/x" })).toThrow();
    expect(createVideoSourceStorageFromEnv({ ...s3, PRIVATE_S3_BUCKET: "ammari-prod-private" }, { fsRootDir: "/tmp/x" })).toBeInstanceOf(S3VideoSourceStorage);
    expect(() => createVideoSourceStorageFromEnv({ ...s3, PRIVATE_S3_BUCKET: "ammari-prod" }, { fsRootDir: "/tmp/x" })).toThrow(/private/);
    expect(() => createVideoSourceStorageFromEnv({ ...s3, PRIVATE_S3_BUCKET: "x-private", S3_BUCKET: "x-private" }, { fsRootDir: "/tmp/x" })).toThrow(/media/);
    expect(() => createVideoSourceStorageFromEnv({ PRIVATE_S3_BUCKET: "ammari-prod-private" }, { fsRootDir: "/tmp/x" })).toThrow(/Missing/);
  });
});
