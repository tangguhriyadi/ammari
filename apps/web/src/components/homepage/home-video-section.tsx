"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { cn } from "@ammari/ui";
import type { ResolvedHomeVideo, ResolvedHomeVideoItem } from "@/lib/content/homepage-resolve";
import { useDocumentHidden, useMediaQuery, usePrefersReducedMotion, useSaveData } from "@/lib/use-media-preferences";
import { mayAutoplayVideo, pickVideoSources } from "@/lib/video/video-sources";
import { buildImageSrcSet, buildImageUrl, IMAGE_SIZES } from "@/lib/storage/public-url";
import { Container } from "@/components/container";
import { OutlineLink } from "@/components/buttons";

// The homepage "Video" section (docs/plans/hero-carousel-and-product-video.md §14), right after the
// product grid. 1-3 muted, looping clips with no controls at all: ambient, like the hero video.
//
// - Layout is pure CSS (no JS measuring), so the server HTML already has the final boxes and CLS
//   stays 0: every clip sits in a box with its own aspect ratio (9:16 when unknown).
//   Below `md`: stacked, full container width, 16 px apart. From `md`: one clip = two columns
//   (clip at most 640 px tall, text and "Lihat produk" beside it); 2-3 clips = one centred row of
//   equal height (600 px, less when the row would not fit), 24 px apart.
// - Network: nothing but the poster (lazy) until the section is within 200 px of the viewport;
//   only then do the <source>s attach (preload="none"), so a visitor who never scrolls here
//   downloads no video.
// - Playback: a clip plays only while at least 30% of it is visible and the tab is visible, pauses
//   otherwise, and resumes by itself. prefers-reduced-motion or Save-Data: poster only (no <video>
//   at all). A browser that refuses muted autoplay: poster, silently.

/** Tailwind's `md`. */
const WIDE_MEDIA = "(min-width: 768px)";
const SINGLE_MAX_HEIGHT_PX = 640;
const ROW_HEIGHT_PX = 600;
const ROW_GAP_PX = 24;
/** Container gutters at `lg` (40 px each side): the row's height is worked out from what is left. */
const CONTAINER_GUTTERS_PX = 80;
const CONTAINER_MAX_PX = 1440;
/** At least this much of a clip must be visible for it to play. */
const PLAY_THRESHOLD = 0.3;

/** width / height of a clip, from the encoded video, else its poster, else 9:16 (vertical). */
export function homeVideoAspect(video: Pick<ResolvedHomeVideoItem, "width" | "height" | "posterWidth" | "posterHeight">): number {
  if (video.width && video.height) return video.width / video.height;
  if (video.posterWidth && video.posterHeight) return video.posterWidth / video.posterHeight;
  return 9 / 16;
}

/** The row's shared height for 2-3 clips: 600 px, or less when their widths at 600 px (plus gaps)
 * would overflow the container. */
function rowHeightCss(aspects: readonly number[]): string {
  const sum = aspects.reduce((total, aspect) => total + aspect, 0);
  const gaps = ROW_GAP_PX * (aspects.length - 1);
  return `min(${ROW_HEIGHT_PX}px, calc((min(100vw, ${CONTAINER_MAX_PX}px) - ${CONTAINER_GUTTERS_PX + gaps}px) / ${sum.toFixed(4)}))`;
}

/** Sets `near` once the element comes within 200 px of the viewport (and stays set). */
function useNearViewport(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    // Every supported browser has IntersectionObserver; without it the poster simply stays.
    if (!element || near || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, near]);
  return near;
}

function HomeVideoClip({ video, base, near, motionAllowed, layout, aspect }: {
  video: ResolvedHomeVideoItem;
  base: string;
  near: boolean;
  motionAllowed: boolean;
  layout: "single" | "row";
  aspect: number;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const [refused, setRefused] = useState(false);
  const hidden = useDocumentHidden();
  const wide = useMediaQuery(WIDE_MEDIA);
  const playable = motionAllowed && !refused;
  const shouldPlay = playable && near && visible && !hidden;

  useEffect(() => {
    const element = boxRef.current;
    if (!element || !playable || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        setVisible(Boolean(entry?.isIntersecting && entry.intersectionRatio >= PLAY_THRESHOLD));
      },
      { threshold: [0, PLAY_THRESHOLD] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [playable]);

  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    // React does not always reflect `muted` as the property; muted autoplay requires it.
    element.muted = true;
    if (!shouldPlay) {
      element.pause();
      return;
    }
    void element.play().catch((error: unknown) => {
      // Autoplay refused (Low Power Mode, a strict browser policy): the poster stays, silently.
      // Other failures (an interrupted play, a file that will not load) leave the poster showing
      // under the empty <video> as well.
      if (error instanceof DOMException && error.name === "NotAllowedError") setRefused(true);
    });
  }, [shouldPlay, wide]);

  const posterSizes =
    layout === "single"
      ? `${WIDE_MEDIA} ${Math.round(SINGLE_MAX_HEIGHT_PX * aspect)}px, calc(100vw - 32px)`
      : `${WIDE_MEDIA} ${Math.round(ROW_HEIGHT_PX * aspect)}px, calc(100vw - 32px)`;

  return (
    <div
      ref={boxRef}
      className={cn(
        "relative w-full overflow-hidden bg-surface",
        layout === "single" ? "md:w-[min(100%,var(--home-video-max-w))]" : "md:h-[var(--home-video-row-h)] md:w-auto md:flex-none",
      )}
      style={{ aspectRatio: `${aspect}`, "--home-video-max-w": `${Math.round(SINGLE_MAX_HEIGHT_PX * aspect)}px` } as CSSProperties}
      data-testid="home-video-item"
      data-playing={shouldPlay ? "true" : "false"}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- our own srcset, like every storefront image */}
      <img
        src={buildImageUrl(base, video.posterStorageKey, 800)}
        srcSet={buildImageSrcSet(base, video.posterStorageKey, IMAGE_SIZES)}
        sizes={posterSizes}
        alt={video.description}
        loading="lazy"
        decoding="async"
        className="absolute inset-0 size-full object-cover"
        data-testid="home-video-poster"
      />
      {playable && (
        <video
          key={wide ? "wide" : "narrow"}
          ref={videoRef}
          className="absolute inset-0 size-full object-cover"
          muted
          loop
          playsInline
          preload="none"
          disablePictureInPicture
          aria-hidden="true"
          tabIndex={-1}
          data-testid="home-video"
        >
          {near &&
            pickVideoSources(base, video.storageKey, video.renditions, { wide }).map((source) => <source key={source.src} src={source.src} type={source.type} />)}
        </video>
      )}
    </div>
  );
}

/** A clip linked to a product is one link ("Lihat {name}", with the clip's description as its
 * accessible description, since the label replaces the poster's alt text); otherwise it is not
 * interactive. */
function ClipLink({ video, className, children }: { video: ResolvedHomeVideoItem; className?: string; children: ReactNode }) {
  const descriptionId = useId();
  if (!video.href) return <div className={className}>{children}</div>;
  return (
    <Link
      href={video.href}
      aria-label={`Lihat ${video.productName}`}
      aria-describedby={descriptionId}
      className={cn("block focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink", className)}
    >
      {children}
      <span id={descriptionId} className="sr-only">
        {video.description}
      </span>
    </Link>
  );
}

function SectionText({ section, headingId }: { section: ResolvedHomeVideo; headingId: string }) {
  if (!section.title && !section.subtitle) return null;
  return (
    <div className="flex flex-col gap-2">
      {section.title && (
        <h2 id={headingId} className="font-serif text-2xl font-normal text-ink">
          {section.title}
        </h2>
      )}
      {section.subtitle && <p className="text-[15px] text-ink-muted">{section.subtitle}</p>}
    </div>
  );
}

export function HomeVideoSection({ section, base }: { section: ResolvedHomeVideo; base: string }) {
  const sectionRef = useRef<HTMLElement>(null);
  const near = useNearViewport(sectionRef);
  const reducedMotion = usePrefersReducedMotion();
  const saveData = useSaveData();
  const motionAllowed = mayAutoplayVideo({ reducedMotion, saveData });
  const headingId = "video-heading";
  const aspects = section.videos.map(homeVideoAspect);
  const single = section.videos.length === 1;
  const first = section.videos[0]!;
  const label = section.title ? { "aria-labelledby": headingId } : { "aria-label": "Video" };

  return (
    <section
      ref={sectionRef}
      id="video"
      className="scroll-mt-14 py-10 md:py-14"
      data-testid="home-video-section"
      data-layout={single ? "single" : "row"}
      data-near={near ? "true" : "false"}
      {...label}
    >
      <Container>
        {single ? (
          <div className="flex flex-col gap-6 md:grid md:grid-cols-2 md:items-center md:gap-10">
            {/* DOM order = desktop reading/focus order (clip, then text and button); on phones the
                text moves above the clip visually only. */}
            <ClipLink video={first} className="flex justify-center">
              <HomeVideoClip video={first} base={base} near={near} motionAllowed={motionAllowed} layout="single" aspect={aspects[0]!} />
            </ClipLink>
            <div className="order-first flex flex-col gap-4 md:order-none md:items-start">
              <SectionText section={section} headingId={headingId} />
              {first.href && (
                <OutlineLink href={first.href} className="hidden md:inline-flex" data-testid="home-video-product-button">
                  Lihat produk
                </OutlineLink>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            <SectionText section={section} headingId={headingId} />
            <div
              className="flex flex-col gap-4 md:flex-row md:justify-center md:gap-6"
              style={{ "--home-video-row-h": rowHeightCss(aspects) } as CSSProperties}
              data-testid="home-video-list"
            >
              {section.videos.map((video, index) => (
                <ClipLink key={video.id} video={video} className="md:flex-none">
                  <HomeVideoClip video={video} base={base} near={near} motionAllowed={motionAllowed} layout="row" aspect={aspects[index]!} />
                </ClipLink>
              ))}
            </div>
          </div>
        )}
      </Container>
    </section>
  );
}
