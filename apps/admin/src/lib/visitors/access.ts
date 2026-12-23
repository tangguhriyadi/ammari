import "server-only";
import { requirePermission } from "@/lib/auth/require-permission";

/** Every "Pengunjung" read goes through this (docs/plans/visitor-analytics.md §6): the page calls it,
 * and so does each loader, so a figure can never be read without analytics.view. */
export async function requireVisitorAnalyticsAccess() {
  return requirePermission("analytics.view");
}
