"use server";

import { after } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/require-permission";
import { runAction, type ActionResult } from "@/lib/action-result";
import { ActionError } from "@/lib/errors";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import * as videos from "@/lib/videos/queries";
import { kickVideoQueue, revalidateVideoOwner } from "@/lib/videos/runtime";
import { validateVideoUploadRequest } from "@/lib/videos/validation";
import { POSTER_GENERIC_ERROR, validatePosterFile } from "@/lib/videos/poster-file";
import type { AdminVideoRow, StartedVideoUpload } from "@/lib/videos/queries";

// Video uploads and management (docs/plans/hero-carousel-and-product-video.md §3, §6). Product
// videos need `products.manage`, hero videos `content.manage`; every action re-derives the owner
// from the database row, never from the client.

const ownerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("product"), productId: z.string().uuid() }),
  z.object({ kind: z.literal("hero") }),
  z.object({ kind: z.literal("home_video") }),
]);

const startSchema = z.object({
  owner: ownerSchema,
  fileName: z.string().min(1).max(255),
  contentType: z.string().max(100),
  bytes: z.number().int(),
});

const videoIdSchema = z.string().uuid("Video tidak valid.");

async function requireOwnerPermission(owner: { kind: "product" | "hero" | "home_video" }) {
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
    for (const kind of ["product", "hero", "home_video"] as const) {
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
    // Hero and homepage-section videos are removed by taking them off their slide/section; they are
    // cleaned up once neither the draft nor the published section references them (homepage.ts),
    // never deleted while live.
    if (video.ownerKind !== "product") throw new ActionError("Video beranda dihapus lewat bagiannya.");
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

/** "Ganti poster" (product, hero and homepage-section videos). Always answers with a typed result:
 * a refused file or ANY unexpected failure comes back as `{ ok: false, error }` for the video card
 * to show inline, never as a thrown error (which would take the whole admin page to the error
 * boundary). Only Next's own interrupts (forbidden/redirect from the permission check) propagate. */
export async function replaceVideoPosterAction(formData: FormData): Promise<ActionResult> {
  const id = videoIdSchema.safeParse(formData.get("videoId"));
  const file = formData.get("file");
  if (!id.success || !(file instanceof File)) return { ok: false, error: "Input tidak valid." };
  try {
    return await runAction(async () => {
      const { video, session } = await authorizeVideo(id.data);
      const refused = validatePosterFile(file);
      if (refused) throw new ActionError(refused);
      await videos.replaceVideoPoster(id.data, Buffer.from(await file.arrayBuffer()), session.staffUser.id);
      // The poster is replaced (committed) from here on: a failed cache refresh must not be reported
      // as a failed replacement. The storefront's own TTL still catches up.
      try {
        if (video.productId) revalidateAdmin("/products");
        else revalidateAdmin("/content");
        await revalidateVideoOwner(video.productId);
      } catch (error) {
        console.warn("[videos] poster replaced, but the cache refresh failed", { videoId: id.data, error: error instanceof Error ? error.message : String(error) });
      }
      return undefined;
    });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[videos] poster replacement failed", { videoId: id.data, error: error instanceof Error ? error.message : String(error) });
    return { ok: false, error: POSTER_GENERIC_ERROR };
  }
}
