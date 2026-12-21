"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef } from "react";
import { usePrefersReducedMotion } from "@/lib/use-media-preferences";

/** If the media is not ready by then, the entrance starts anyway. */
export const ENTRANCE_READY_TIMEOUT_MS = 2500;

const subscribeNever = () => () => {};

/** Resolves once the slide's first image (the photo, or a video slide's poster) is decoded, or
 * its `load`/`error` has fired. A slide with no image, or an image already decoded earlier (a
 * preloaded neighbour), resolves right away. */
export function whenMediaReady(root: Element | null): Promise<void> {
  const img = root?.querySelector("img");
  if (!img) return Promise.resolve();
  if (img.complete && img.naturalWidth > 0) {
    return typeof img.decode === "function" ? img.decode().catch(() => {}) : Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const done = () => {
      img.removeEventListener("load", done);
      img.removeEventListener("error", done);
      resolve();
    };
    img.addEventListener("load", done);
    img.addEventListener("error", done);
  });
}

/** One hero slide's root element and its entrance phase (hero-carousel.tsx, globals.css
 * `[data-entrance]`). The phase is only ever set after hydration and for the active slide: the
 * server HTML and a no-JS visitor get the plain image. `pending` holds the start state (zoomed,
 * dark, text hidden) until the media is ready or 2.5 s have passed, then `run` plays the
 * animation and `onEntranceStart` tells the carousel its autoplay clock may begin. Deactivating
 * resets to nothing, so every activation restarts. Reduced motion never sets a phase. */
export function HeroSlideFrame({ active, onEntranceStart, children, ...rest }: { active: boolean; onEntranceStart: () => void } & ComponentPropsWithoutRef<"div">) {
  const rootRef = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const [ran, setRan] = useState(false);
  const startRef = useRef(onEntranceStart);
  useEffect(() => {
    startRef.current = onEntranceStart;
  });

  useEffect(() => {
    if (!active || reducedMotion || !hydrated) return;
    let live = true;
    const begin = () => {
      if (!live) return;
      live = false;
      clearTimeout(timer);
      setRan(true);
      startRef.current();
    };
    const timer = setTimeout(begin, ENTRANCE_READY_TIMEOUT_MS);
    void whenMediaReady(rootRef.current).then(begin);
    return () => {
      live = false;
      clearTimeout(timer);
      setRan(false);
    };
  }, [active, reducedMotion, hydrated]);

  const phase = active && hydrated && !reducedMotion ? (ran ? "run" : "pending") : undefined;
  return (
    <div ref={rootRef} data-entrance={phase} {...rest}>
      {children}
    </div>
  );
}
