import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assertValidPrivateKey } from "./private-client";
import { createS3Client, isS3NotFound, type S3ConnectionConfig } from "./s3-client";

// Raw video uploads (docs/plans/hero-carousel-and-product-video.md §3.1). They go straight from the
// admin's browser to the PRIVATE bucket (never the public media bucket: an untranscoded upload
// still has its audio and metadata), the transcode job downloads them to a temp file, and deletes
// them once the renditions are stored. Deliberately a separate, narrow interface from
// PrivateStorageClient: proofs there are write-once and never deleted by code, and nothing here can
// touch a key outside the video-sources/ segment.

export const VIDEO_SOURCE_SEGMENT = "video-sources/";

export interface VideoUploadTarget {
  /** Absolute (S3 presigned) or admin-relative (fs driver) URL the browser PUTs the file to. */
  url: string;
  /** Headers the browser must send unchanged (they are part of the signature). */
  headers: Record<string, string>;
}

export interface VideoSourceStorage {
  createUploadUrl(key: string, params: { contentType: string; contentLength: number; expiresInSeconds: number; videoId: string }): Promise<VideoUploadTarget>;
  /** Byte size of the stored object, or `null` when it does not exist. */
  head(key: string): Promise<{ bytes: number } | null>;
  /** Streams the object to `filePath` (never buffers it whole). Throws when it does not exist. */
  downloadToFile(key: string, filePath: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export class VideoSourceNotFoundError extends Error {
  constructor(key: string) {
    super(`Video source not found: ${key}`);
    this.name = "VideoSourceNotFoundError";
  }
}

export function assertVideoSourceKey(key: string): void {
  assertValidPrivateKey(key);
  if (!key.includes(VIDEO_SOURCE_SEGMENT)) throw new Error(`Not a video source key: ${JSON.stringify(key)}`);
}

export interface S3VideoSourceStorageConfig extends S3ConnectionConfig {
  bucket: string;
}

export class S3VideoSourceStorage implements VideoSourceStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3VideoSourceStorageConfig) {
    this.client = createS3Client(config);
    this.bucket = config.bucket;
  }

  async createUploadUrl(key: string, params: Parameters<VideoSourceStorage["createUploadUrl"]>[1]): Promise<VideoUploadTarget> {
    assertVideoSourceKey(key);
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: params.contentType,
      ContentLength: params.contentLength,
    });
    // content-type and content-length are SIGNED: the browser cannot send a larger or different
    // file than the one the server validated.
    const url = await getSignedUrl(this.client, command, {
      expiresIn: params.expiresInSeconds,
      signableHeaders: new Set(["content-type", "content-length"]),
    });
    // Content-Length is set by the browser itself from the file; only Content-Type is sent explicitly
    // (the R2 CORS rule must allow that one header).
    return { url, headers: { "Content-Type": params.contentType } };
  }

  async head(key: string): Promise<{ bytes: number } | null> {
    assertVideoSourceKey(key);
    try {
      const response = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { bytes: Number(response.ContentLength ?? 0) };
    } catch (error) {
      if (isS3NotFound(error)) return null;
      throw error;
    }
  }

  async downloadToFile(key: string, filePath: string): Promise<void> {
    assertVideoSourceKey(key);
    let body: unknown;
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      body = response.Body;
    } catch (error) {
      if (isS3NotFound(error)) throw new VideoSourceNotFoundError(key);
      throw error;
    }
    if (!(body instanceof Readable)) throw new Error("Unexpected S3 body type for a video source download");
    await pipeline(body, createWriteStream(filePath, { mode: 0o600 }));
  }

  async delete(key: string): Promise<void> {
    assertVideoSourceKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/** Local development / e2e: files under a git-ignored folder. Presigning is impossible, so the
 * upload URL is the admin's own dev-only route, which streams the body in with `writeFromStream`. */
export class FsVideoSourceStorage implements VideoSourceStorage {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private pathFor(key: string): string {
    assertVideoSourceKey(key);
    const resolved = path.resolve(this.rootDir, key);
    if (!resolved.startsWith(this.rootDir + path.sep)) throw new Error(`Invalid video source key: ${JSON.stringify(key)}`);
    return resolved;
  }

  async createUploadUrl(key: string, params: { contentType: string; videoId: string }): Promise<VideoUploadTarget> {
    assertVideoSourceKey(key);
    return { url: `/api/video-uploads/${encodeURIComponent(params.videoId)}`, headers: { "Content-Type": params.contentType } };
  }

  /** Streams `body` to the key's file, refusing more than `maxBytes` (the partial file is removed). */
  async writeFromStream(key: string, body: ReadableStream<Uint8Array>, maxBytes: number): Promise<number> {
    const filePath = this.pathFor(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    let written = 0;
    const limited = Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>).map((chunk: Buffer) => {
      written += chunk.length;
      if (written > maxBytes) throw new Error("upload exceeds the declared size");
      return chunk;
    });
    try {
      await pipeline(limited, createWriteStream(filePath, { mode: 0o600 }));
    } catch (error) {
      await rm(filePath, { force: true });
      throw error;
    }
    return written;
  }

  async head(key: string): Promise<{ bytes: number } | null> {
    try {
      return { bytes: (await stat(this.pathFor(key))).size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async downloadToFile(key: string, filePath: string): Promise<void> {
    const source = this.pathFor(key);
    try {
      await stat(source);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new VideoSourceNotFoundError(key);
      throw error;
    }
    await pipeline(createReadStream(source), createWriteStream(filePath, { mode: 0o600 }));
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}

/** Builds the video-source storage from the same env as the private client
 * (createPrivateStorageClientFromEnv): `fs` / `memory` drivers (both backed by files here, a
 * video is too large to keep in memory) only in development/test, otherwise the private bucket. */
export function createVideoSourceStorageFromEnv(env: Record<string, string | undefined>, options: { fsRootDir: string }): VideoSourceStorage {
  const driver = env.PRIVATE_STORAGE_DRIVER?.trim() ?? "";
  const isLocal = env.NODE_ENV === "development" || env.NODE_ENV === "test";
  if (driver === "memory" || driver === "fs") {
    if (!isLocal) throw new Error(`PRIVATE_STORAGE_DRIVER=${driver} is only allowed in development or test.`);
    return new FsVideoSourceStorage(options.fsRootDir);
  }
  if (driver !== "") throw new Error(`Unknown PRIVATE_STORAGE_DRIVER "${driver}".`);
  const required = ["S3_ENDPOINT", "S3_REGION", "PRIVATE_S3_BUCKET", "PRIVATE_S3_ACCESS_KEY_ID", "PRIVATE_S3_SECRET_ACCESS_KEY"] as const;
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length > 0) throw new Error(`Missing required env var(s) for video uploads: ${missing.join(", ")}.`);
  const bucket = env.PRIVATE_S3_BUCKET!.trim();
  if (!bucket.endsWith("-private")) throw new Error("PRIVATE_S3_BUCKET must be the private bucket (name ending in -private).");
  if (env.S3_BUCKET?.trim() === bucket) throw new Error("PRIVATE_S3_BUCKET must not be the public media bucket.");
  return new S3VideoSourceStorage({
    endpoint: env.S3_ENDPOINT!.trim(),
    region: env.S3_REGION!.trim(),
    bucket,
    accessKeyId: env.PRIVATE_S3_ACCESS_KEY_ID!.trim(),
    secretAccessKey: env.PRIVATE_S3_SECRET_ACCESS_KEY!.trim(),
  });
}
