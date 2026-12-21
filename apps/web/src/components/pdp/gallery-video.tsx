"use client";

import { useEffect, useRef, useState } from "react";
import type { ProductGalleryItem } from "@/lib/content/product-view";
import { buildImageUrl } from "@/lib/storage/public-url";
import { pickVideoSources, shouldPlayGalleryVideo, videoToggleLabel } from "@/lib/video/video-sources";
import { useDocumentHidden, useMediaQuery, usePrefersReducedMotion, useSaveData } from "@/lib/use-media-preferences";
import { VideoControlButton } from "@/components/video-control";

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
  /** Bumped by the gallery when the shopper taps the main slot: start playing. */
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

  if (playSignal !== seenSignal) {
    setSeenSignal(playSignal);
    setUserPaused(false);
    setUserPlays((count) => count + 1);
  }
  const userRequested = userPlays > 0;
  const idle = !firstSlide || idleReady;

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
  // The shopper's own play, or autoplay allowed by their preferences: the toggle is on offer.
  const playbackOffered = !userPaused && (userRequested || (idle && !autoplayRefused && !reducedMotion && !saveData));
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
          className="absolute inset-0 size-full bg-image-bg object-cover"
          poster={buildImageUrl(storageBaseUrl, item.storageKey, 1600)}
          muted
          loop
          playsInline
          preload="none"
          aria-label={item.altText}
          data-testid="gallery-video-player"
        >
          {sources.map((source) => (
            <source key={source.src} src={source.src} type={source.type} />
          ))}
        </video>
      )}
      {playbackOffered ? (
        <VideoControlButton
          size="sm"
          icon={wantsPlay ? "pause" : "play"}
          aria-label={videoToggleLabel(wantsPlay)}
          aria-pressed={!wantsPlay}
          onClick={() => (wantsPlay ? setUserPaused(true) : setUserPlays((count) => count + 1))}
          // Touch: always shown (WCAG 2.2.2). Pointer devices: on hover or keyboard focus.
          className="pointer-events-auto absolute right-3 bottom-12 opacity-100 transition-opacity duration-200 can-hover:opacity-0 can-hover:group-hover:opacity-100 focus-visible:opacity-100"
          data-testid="gallery-video-toggle"
        />
      ) : (
        <VideoControlButton
          size="lg"
          icon="play"
          onClick={() => {
            setUserPaused(false);
            setAutoplayRefused(false);
            setUserPlays((count) => count + 1);
          }}
          // The gallery's main button already plays the video for keyboard and screen reader users.
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-auto absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          data-testid="gallery-video-play"
        />
      )}
    </div>
  );
}
