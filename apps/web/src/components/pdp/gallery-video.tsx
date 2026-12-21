"use client";

import { useEffect, useRef, useState } from "react";
import type { ProductGalleryItem } from "@/lib/content/product-view";
import { buildImageUrl } from "@/lib/storage/public-url";
import { pickVideoSources, shouldPlayGalleryVideo, videoToggleLabel } from "@/lib/video/video-sources";
import { useDocumentHidden, useMediaQuery, usePrefersReducedMotion, useSaveData } from "@/lib/use-media-preferences";
import { VideoPlayButton } from "@/components/video-play-button";

/** The player over the PDP gallery's main slot while the current item is a video. It is mounted
 * only for the active slide. The poster underneath is the gallery's own image and stays the first
 * paint; no `<video>` (so no source, no bytes) exists until the slide is first at least 60% in
 * view. From then on it plays muted and looped while visible and the tab is shown, and pauses
 * otherwise (see `shouldPlayGalleryVideo`). Under reduced motion / Save-Data, after a manual pause
 * or when the browser refuses autoplay, only the poster and the big play button show. Everything
 * but the buttons passes pointer events through, so swipes still reach the gallery. */
export function GalleryVideo({
  item,
  storageBaseUrl,
  firstSlide,
  playSignal,
}: {
  item: ProductGalleryItem & { video: NonNullable<ProductGalleryItem["video"]> };
  storageBaseUrl: string;
  /** The video is the first gallery item: autoplay waits until the page is idle (never the LCP). */
  firstSlide: boolean;
  /** Bumped by the gallery when the shopper taps the main slot: toggles play and pause. */
  playSignal: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const [everVisible, setEverVisible] = useState(false);
  const [idleReady, setIdleReady] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [userPlays, setUserPlays] = useState(0);
  const [autoplayRefused, setAutoplayRefused] = useState(false);
  // A tap on an EARLIER video bumped the signal before this one mounted: only later taps count.
  const [seenSignal, setSeenSignal] = useState(playSignal);
  const wide = useMediaQuery("(min-width: 768px)");
  const reducedMotion = usePrefersReducedMotion();
  const saveData = useSaveData();
  const documentHidden = useDocumentHidden();

  const userRequested = userPlays > 0;
  const idle = !firstSlide || idleReady;
  // The shopper's own play, or autoplay allowed by their preferences: the video is playing (or
  // about to). Otherwise it is paused (by the shopper, or autoplay is not allowed) and the big play
  // button shows.
  const playbackOffered = !userPaused && (userRequested || (idle && !autoplayRefused && !reducedMotion && !saveData));

  /** One toggle for every way of tapping the video: pause while it plays, play while it is paused. */
  function toggle() {
    if (playbackOffered) {
      setUserPaused(true);
      return;
    }
    setUserPaused(false);
    setAutoplayRefused(false);
    setUserPlays((count) => count + 1);
  }

  if (playSignal !== seenSignal) {
    setSeenSignal(playSignal);
    toggle();
  }

  useEffect(() => {
    if (!firstSlide) return;
    const ready = () => setIdleReady(true);
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(ready, { timeout: 2000 });
      return () => cancelIdleCallback(handle);
    }
    const handle = window.setTimeout(ready, 200);
    return () => window.clearTimeout(handle);
  }, [firstSlide]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const inView = Boolean(entry?.isIntersecting);
        setVisible(inView);
        if (inView) setEverVisible(true);
      },
      { threshold: 0.6 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const wantsPlay = shouldPlayGalleryVideo({ active: true, visible, documentHidden, idle, reducedMotion, saveData, userRequested, userPaused, autoplayRefused });
  // Sources attach only once the slide has been in view (or the shopper asked for the video).
  const [everAttached, setEverAttached] = useState(false);
  const shouldAttach = userRequested || (everVisible && playbackOffered);
  if (shouldAttach && !everAttached) setEverAttached(true);
  // Once attached the element stays (paused), so a pause never drops the loaded video.
  const attached = shouldAttach || everAttached;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (!wantsPlay) {
      video.pause();
      return;
    }
    video.muted = true;
    void video.play().catch((error: unknown) => {
      // Autoplay refused (e.g. iOS Low Power Mode): back to the poster with its play button. Any
      // other failure (a file that will not load) leaves the poster as it is.
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        setAutoplayRefused(true);
        setUserPlays(0);
      }
    });
  }, [wantsPlay, attached]);

  const sources = pickVideoSources(storageBaseUrl, item.video.storageKey, item.video.renditions, { wide });

  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0" data-testid="gallery-video">
      {attached && (
        <video
          key={wide ? "wide" : "narrow"}
          ref={videoRef}
          poster={buildImageUrl(storageBaseUrl, item.storageKey, 1600)}
          muted
          loop
          playsInline
          preload="none"
          // The video is the tap target (taps reach it through the gallery's main button, which
          // also keeps swipes working): one control, named for what a press does.
          role="button"
          tabIndex={0}
          aria-label={videoToggleLabel(wantsPlay)}
          aria-pressed={!wantsPlay}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            toggle();
          }}
          className="absolute inset-0 size-full bg-image-bg object-cover focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-white focus-visible:outline-solid"
          data-testid="gallery-video-player"
        >
          {sources.map((source) => (
            <source key={source.src} src={source.src} type={source.type} />
          ))}
        </video>
      )}
      {!playbackOffered && (
        <VideoPlayButton
          onClick={toggle}
          aria-label="Putar video"
          className="pointer-events-auto absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          data-testid="gallery-video-play"
        />
      )}
    </div>
  );
}
