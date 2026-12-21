"use client";

import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import type { ProductGalleryItem } from "@/lib/content/product-view";
import { buildImageUrl } from "@/lib/storage/public-url";
import { mayAutoplayVideo, pickVideoSources } from "@/lib/video/video-sources";
import { useMediaQuery, usePrefersReducedMotion, useSaveData } from "@/lib/use-media-preferences";

/** The player over the PDP gallery's main slot when the current item is a video
 * (docs/plans/hero-carousel-and-product-video.md §5). The poster underneath is the gallery's own
 * image; until the shopper plays it, only a play button sits on top (everything else passes
 * pointer events through, so swipes still reach the gallery). Always muted, looped, inline, with
 * native controls once playing. The first gallery item may start by itself while in view, unless
 * the shopper prefers reduced motion or saves data. */
export function GalleryVideo({
  item,
  storageBaseUrl,
  autoplayWhenVisible,
  playSignal,
}: {
  item: ProductGalleryItem & { video: NonNullable<ProductGalleryItem["video"]> };
  storageBaseUrl: string;
  autoplayWhenVisible: boolean;
  /** Bumped by the gallery when the shopper taps the main slot: start playing. */
  playSignal: number;
}) {
  // Every play request (the gallery's tap signal, the play button, the first item coming into view)
  // counts up; an autoplay refusal remembers the count it refused, so `playing` is derived, never
  // copied into state by an effect.
  const [localPlays, setLocalPlays] = useState(0);
  // Seeded with the signal at mount: a tap on an EARLIER video (the signal lives in the gallery)
  // must not start this one. Only a tap while this item is current counts.
  const [refusedAt, setRefusedAt] = useState(playSignal);
  const requests = playSignal + localPlays;
  const playing = requests > refusedAt;
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const wide = useMediaQuery("(min-width: 768px)");
  const reducedMotion = usePrefersReducedMotion();
  const saveData = useSaveData();
  const mayAutoplay = autoplayWhenVisible && mayAutoplayVideo({ reducedMotion, saveData });

  useEffect(() => {
    if (!mayAutoplay) return;
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          if (videoRef.current) void videoRef.current.play().catch(() => undefined);
          else setLocalPlays((count) => count + 1);
        } else {
          videoRef.current?.pause();
        }
      },
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [mayAutoplay]);

  useEffect(() => {
    if (!playing) return;
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    void video.play().catch((error: unknown) => {
      // Autoplay refused (e.g. iOS Low Power Mode): back to the poster with its play button. Any
      // other failure (a file that will not load) keeps the native player, which shows its own state.
      if (error instanceof DOMException && error.name === "NotAllowedError") setRefusedAt(requests);
    });
  }, [playing, requests]);

  const sources = pickVideoSources(storageBaseUrl, item.video.storageKey, item.video.renditions, { wide });

  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0" data-testid="gallery-video">
      {playing ? (
        <video
          key={wide ? "wide" : "narrow"}
          ref={videoRef}
          className="pointer-events-auto absolute inset-0 size-full bg-image-bg object-cover"
          poster={buildImageUrl(storageBaseUrl, item.storageKey, 1600)}
          muted
          loop
          playsInline
          controls
          preload="auto"
          aria-label={item.altText}
          data-testid="gallery-video-player"
        >
          {sources.map((source) => (
            <source key={source.src} src={source.src} type={source.type} />
          ))}
        </video>
      ) : (
        <button
          type="button"
          onClick={() => setLocalPlays((count) => count + 1)}
          // The gallery's main button already plays the video for keyboard and screen reader users.
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-auto absolute top-1/2 left-1/2 flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center bg-bg/90 text-ink"
          data-testid="gallery-video-play"
        >
          <Play className="ml-1 size-7" strokeWidth={1.4} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
