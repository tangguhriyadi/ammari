"use client";

import { useEffect } from "react";
import { track } from "@/lib/analytics/track";

/** Fires one funnel event when it mounts (the PDP's view_item, checkout's begin_checkout). */
export function TrackOnMount({ event, productId }: { event: "vi" | "bc"; productId?: string }) {
  useEffect(() => {
    track(event, productId);
  }, [event, productId]);
  return null;
}
