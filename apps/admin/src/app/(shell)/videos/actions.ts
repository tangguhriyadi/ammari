"use server";

import { after } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/require-permission";
import { runAction, type ActionResult } from "@/lib/action-result";
import { ActionError } from "@/lib/errors";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import * as videos from "@/lib/videos/queries";
import { kickVideoQueue, revalidateVideoOwner } from "@/lib/videos/runtime";
import { validateVideoUploadRequest } from "@/lib/videos/validation";
import type { AdminVideoRow, StartedVideoUpload } from "@/lib/videos/queries";

// Video uploads and management (docs/plans/hero-carousel-and-product-video.md §3, §6). Product
// videos need `products.manage`, hero videos `content.manage`; every action re-derives the owner
// from the database row, never from the client.

const ownerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("product"), productId: z.string().uuid() }),
  z.object({ kind: z.literal("hero") }),
]);

const startSchema = z.object({
  owner: ownerSchema,
  fileName: z.string().min(1).max(255),
  contentType: z.string().max(100),
  bytes: z.number().int(),
});

const videoIdSchema = z.string().uuid("Video tidak valid.");

async function requireOwnerPermission(owner: { kind: "product" | "hero" }) {
  return requirePermission(owner.kind === "product" ? "products.manage" : "content.manage");
}

/** Loads the row and checks the caller may manage it. */
async function authorizeVideo(videoId: string) {
  const video = await videos.getVideoOwner(videoId);
  if (!video) throw new ActionError("Video tidak ditemukan.");
  const session = await requireOwnerPermission({ kind: video.ownerKind });
  return { video, session };
}

function kickQueue() {
  after(async () => {
    try {
      await kickVideoQueue();
    } catch (error) {
      console.error("[videos] queue kick failed; the cron run retries", { error: error instanceof Error ? error.message : String(error) });
    }
  });
}

export async function startVideoUploadAction(input: z.input<typeof startSchema>): Promise<ActionResult<StartedVideoUpload>> {
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Input tidak valid." };
  const session = await requireOwnerPermission(parsed.data.owner);
  const file = validateVideoUploadRequest(parsed.data);
  if (!file.ok) return { ok: false, error: file.error };
  return runAction(() => videos.startVideoUpload(parsed.data.owner, file, session.staffUser.id));
}

export async function completeVideoUploadAction(videoId: string): Promise<ActionResult> {
  const id = videoIdSchema.safeParse(videoId);
  if (!id.success) return { ok: false, error: "Video tidak valid." };
  return runAction(async () => {
    const { video } = await authorizeVideo(id.data);
    await videos.completeVideoUpload(id.data);
    kickQueue();
    if (video.productId) revalidateAdmin("/products");
    return undefined;
  });
}

export async function getVideoStatusesAction(videoIds: string[]): Promise<ActionResult<AdminVideoRow[]>> {
  const ids = z.array(videoIdSchema).max(20).safeParse(videoIds);
  if (!ids.success) return { ok: false, error: "Input tidak valid." };
  return runAction(async () => {
    const rows = await videos.listVideosByIds(ids.data);
    // Only rows the caller may see.
    const allowed: AdminVideoRow[] = [];
    for (const kind of ["product", "hero"] as const) {
      const ofKind = rows.filter((row) => row.ownerKind === kind);
      if (ofKind.length === 0) continue;
      await requireOwnerPermission({ kind });
      allowed.push(...ofKind);
    }
    return allowed;
  });
}

export async function deleteVideoAction(videoId: string): Promise<ActionResult> {
  const id = videoIdSchema.safeParse(videoId);
  if (!id.success) return { ok: false, error: "Video tidak valid." };
  return runAction(async () => {
    const { video, session } = await authorizeVideo(id.data);
    // Hero videos are removed by taking them off their slide; they are cleaned up once neither the
    // draft nor the published hero references them (homepage.ts), never deleted while live.
    if (video.ownerKind !== "product") throw new ActionError("Video hero dihapus lewat slide-nya.");
    await videos.deleteVideo(id.data, session.staffUser.id);
    if (video.productId) {
      revalidateAdmin("/products");
      await revalidateVideoOwner(video.productId);
    }
    return undefined;
  });
}

export async function setProductVideoPositionAction(videoId: string, position: number): Promise<ActionResult> {
  const id = videoIdSchema.safeParse(videoId);
  if (!id.success) return { ok: false, error: "Video tidak valid." };
  return runAction(async () => {
    const { video, session } = await authorizeVideo(id.data);
    if (video.ownerKind !== "product" || !video.productId) throw new ActionError("Video tidak valid.");
    await videos.setProductVideoPosition(id.data, position, session.staffUser.id);
    revalidateAdmin("/products");
    await revalidateVideoOwner(video.productId);
    return undefined;
  });
}

export async function retryVideoAction(videoId: string): Promise<ActionResult> {
  const id = videoIdSchema.safeParse(videoId);
  if (!id.success) return { ok: false, error: "Video tidak valid." };
  return runAction(async () => {
    await authorizeVideo(id.data);
    await videos.retryVideo(id.data);
    kickQueue();
    return undefined;
  });
}

export async function replaceVideoPosterAction(formData: FormData): Promise<ActionResult> {
  const id = videoIdSchema.safeParse(formData.get("videoId"));
  const file = formData.get("file");
  if (!id.success || !(file instanceof File)) return { ok: false, error: "Input tidak valid." };
  return runAction(async () => {
    const { video, session } = await authorizeVideo(id.data);
    if (file.size > 10 * 1024 * 1024) throw new ActionError("Ukuran file maksimal 10 MB.");
    await videos.replaceVideoPoster(id.data, Buffer.from(await file.arrayBuffer()), session.staffUser.id);
    if (video.productId) revalidateAdmin("/products");
    else revalidateAdmin("/content");
    await revalidateVideoOwner(video.productId);
    return undefined;
  });
}
