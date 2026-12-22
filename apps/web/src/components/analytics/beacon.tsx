"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { applyOptOutParam, trackPageView } from "@/lib/analytics/track";

// The page-view beacon (docs/plans/visitor-analytics.md §3.1). Always rendered by the root layout (which
// stays static); POST /api/a is the only gate and tells it to stop with `x-analytics: off`. Renders nothing. It reads the query string inside the effect, never with
// useSearchParams, so it cannot make a page dynamic or need a Suspense boundary.
export function Beacon() {
  const pathname = usePathname();

  useEffect(() => {
    applyOptOutParam();
    return trackPageView();
  }, [pathname]);

  return null;
}
