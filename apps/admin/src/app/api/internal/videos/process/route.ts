import { authorizeCronRequest, cronJson } from "@/lib/internal/cron-auth";
import { runVideoQueue } from "@/lib/videos/processor";
import { getVideoJobDeps, isVideoWorker } from "@/lib/videos/runtime";

// The video transcode queue (docs/plans/hero-carousel-and-product-video.md §3.3):
// `POST /api/internal/videos/process`, called every minute by the cron service and once after each
// completed upload, straight at the `video-worker` container (the admin image run as a separate
// service with its own memory limit, VIDEO_WORKER=on). The admin container that serves staff
// refuses it (503), so ffmpeg never runs under the admin server's 450 MB cap. One run at a time
// (advisory lock); keeps running if the caller hangs up.

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = authorizeCronRequest(request, "videos");
  if (!auth.ok) return auth.response;
  if (!isVideoWorker()) return cronJson(503, { error: "not a video worker" });

  try {
    const summary = await runVideoQueue(getVideoJobDeps());
    if (!summary.ran) return cronJson(200, { skipped: "running" });
    if (summary.processed > 0 || summary.reaped > 0) console.info("[videos] queue run", summary);
    return cronJson(200, summary);
  } catch (error) {
    console.error("[videos] queue run failed; retried on the next run", { error: error instanceof Error ? error.message : String(error) });
    return cronJson(500, { error: "video queue failed" });
  }
}
