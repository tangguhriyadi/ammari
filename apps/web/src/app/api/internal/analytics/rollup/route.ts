import { runAnalyticsRollup } from "@ammari/commerce/analytics";
import { errorLogFields } from "@ammari/commerce/errors";
import { withExclusiveRun } from "@ammari/commerce/maintenance";
import { defaultDb } from "@/lib/db";
import { authorizeCronRequest, cronJson } from "@/lib/internal/cron-auth";

// The hourly visitor-analytics rollup (docs/plans/visitor-analytics.md §5.3): `POST
// /api/internal/analytics/rollup`, called by the internal cron service (see lib/internal/cron-auth.ts).
// Recomputes today minus 3 days through yesterday (a payment can land a day later) and deletes the salts
// of finished days as a backstop to the ingest. Not behind ANALYTICS_ENABLED: with collection off it
// just writes empty days. One run at a time (shared advisory lock). Answers 200 with the days done, or
// 500 when any day failed (the others still ran; the next tick retries).

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = authorizeCronRequest(request, "analyticsRollup");
  if (!auth.ok) return auth.response;

  try {
    const run = await withExclusiveRun(defaultDb, "analyticsRollup", () => runAnalyticsRollup(defaultDb));
    if (!run.ran) {
      console.info("[analytics] rollup skipped: another cron run holds the lock");
      return cronJson(200, { skipped: "running" });
    }
    const summary = run.value;
    console.info("[analytics] rollup done", { days: summary.days.length, failed: summary.failed.length, saltsDeleted: summary.saltsDeleted });
    return cronJson(summary.failed.length > 0 ? 500 : 200, summary);
  } catch (error) {
    console.error("[analytics] rollup failed; retried on the next tick", errorLogFields(error));
    return cronJson(500, { error: "rollup failed" });
  }
}
