import { FsVideoSourceStorage } from "@ammari/storage";
import { getStaffSession } from "@/lib/auth/staff-session";
import { getVideoOwner } from "@/lib/videos/queries";
import { getVideoSourceStorage } from "@/lib/videos/runtime";

// Local development / e2e only (docs/plans/hero-carousel-and-product-video.md §3.1): with
// PRIVATE_STORAGE_DRIVER=fs there is no bucket to presign against, so the browser PUTs the video
// here and it is streamed to the git-ignored apps/admin/.private-storage/ folder. Refused (404) in
// production and whenever the S3 driver is active (a deploy always presigns straight to the bucket),
// and Caddy also 404s this path on the admin host. Same checks the presigned URL enforces: a staff
// session with the owner's permission, a row still `uploading`, exactly the declared size.

export const dynamic = "force-dynamic";

function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
}

export async function PUT(request: Request, { params }: { params: Promise<{ videoId: string }> }): Promise<Response> {
  if (process.env.NODE_ENV === "production") return plain(404, "not found");
  const sources = getVideoSourceStorage();
  if (!(sources instanceof FsVideoSourceStorage)) return plain(404, "not found");

  const session = await getStaffSession();
  if (!session) return plain(401, "Unauthorized");
  const { videoId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(videoId)) return plain(404, "not found");
  const video = await getVideoOwner(videoId);
  if (!video) return plain(404, "not found");
  const permission = video.ownerKind === "product" ? "products.manage" : "content.manage";
  if (!session.permissionKeys.includes(permission)) return plain(403, "Forbidden");
  if (video.status !== "uploading") return plain(409, "already uploaded");

  const declared = Number(request.headers.get("content-length"));
  if (declared !== video.sourceBytes || !request.body) return plain(400, "length mismatch");
  try {
    const written = await sources.writeFromStream(video.sourceKey, request.body, video.sourceBytes);
    if (written !== video.sourceBytes) return plain(400, "length mismatch");
  } catch {
    return plain(400, "upload failed");
  }
  return new Response(null, { status: 200 });
}
