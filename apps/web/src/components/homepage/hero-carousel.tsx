"use client";

import { useEffect, useReducer, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import { useDocumentHidden, useMediaQuery, usePrefersReducedMotion, useSaveData } from "@/lib/use-media-preferences";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { cn } from "@ammari/ui";
import type { ResolvedHeroSlide } from "@/lib/content/homepage-resolve";
import {
  AUTOPLAY_INTERVAL_MS,
  PRELOAD_LEAD_MS,
  carouselReducer,
  initialCarouselState,
  isAutoplaying,
  isPlayIntended,
  slideLabel,
  slidesToMount,
} from "@/lib/carousel/carousel-state";
import { mayAutoplayVideo, pickVideoSources } from "@/lib/video/video-sources";
import { VIDEO_CONTROL_FACE } from "@/components/video-control";
import { Eyebrow } from "@/components/eyebrow";
import { HeroCtaLink } from "@/components/buttons";
import { HeroSlideFrame } from "./hero-entrance";
import { HERO_DESKTOP_MEDIA, HeroPicture, HeroPosterPicture } from "./hero-media";

/** Horizontal travel that counts as a swipe rather than a tap or a scroll. */
const SWIPE_THRESHOLD_PX = 50;

const POSITION_CLASSES: Record<ResolvedHeroSlide["textPosition"], string> = {
  left: "items-start text-left",
  center: "items-center text-center",
  right: "items-end text-right",
};

/** Per-slide colour of the eyebrow and headline only ("default" keeps the tone's own classes). */
const TEXT_COLOR_CLASSES: Record<ResolvedHeroSlide["textColor"], string | undefined> = {
  default: undefined,
  black: "text-[#1A1A1A]",
  white: "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.25)]",
};

/** A video slide: the poster always underneath (the LCP image when it is slide 1), the muted,
 * looping video on top only while the slide is current and the shopper allows motion and data
 * (unmounted otherwise, so a hidden slide never plays or keeps downloading). */
function HeroSlideVideo({ slide, base, active, paused, priority }: { slide: ResolvedHeroSlide; base: string; active: boolean; paused: boolean; priority: boolean }) {
  const video = slide.video!;
  const reducedMotion = usePrefersReducedMotion();
  const saveData = useSaveData();
  const wide = useMediaQuery(HERO_DESKTOP_MEDIA);
  // The pause button stops the video too (WCAG 2.2.2), not only the slide timer.
  const play = active && !paused && mayAutoplayVideo({ reducedMotion, saveData });

  return (
    <>
      <HeroPosterPicture
        posterStorageKey={video.posterStorageKey}
        posterWidth={video.posterWidth}
        posterHeight={video.posterHeight}
        alt={video.altText}
        base={base}
        priority={priority}
      />
      {play && (
        <video
          key={wide ? "wide" : "narrow"}
          // React does not always reflect `muted` as the property; autoplay requires it.
          ref={(element) => {
            if (element) element.muted = true;
          }}
          className="absolute inset-0 size-full object-cover"
          muted
          loop
          playsInline
          autoPlay
          preload="auto"
          aria-hidden="true"
          tabIndex={-1}
          data-testid="hero-video"
        >
          {pickVideoSources(base, video.storageKey, video.renditions, { wide }).map((source) => (
            <source key={source.src} src={source.src} type={source.type} />
          ))}
        </video>
      )}
    </>
  );
}

/** The homepage hero carousel (docs/plans/hero-carousel-and-product-video.md §4). Slide 1 renders
 * on the server with its media eager and high priority (the LCP); other slides render their text
 * but no media until shortly before they show. Autoplay every 6 s; pauses on hover, focus inside,
 * touch, a hidden tab, and by the pause button; never autoplays under prefers-reduced-motion. */
export function HeroCarousel({ slides, base }: { slides: ResolvedHeroSlide[]; base: string }) {
  const count = slides.length;
  const [stored, dispatch] = useReducer(carouselReducer, count, (initialCount) => initialCarouselState(initialCount));
  const reducedMotion = usePrefersReducedMotion();
  const hidden = useDocumentHidden();
  // Browser conditions folded in at render (no effect copies them into the reducer).
  const state = { ...stored, reducedMotion, holds: hidden ? [...stored.holds, "hidden" as const] : stored.holds };
  // The neighbours' media is mounted once this equals the current index (set shortly before the
  // next slide is due, or when the shopper reaches for the controls); a new index resets it.
  const [preloadIndex, setPreloadIndex] = useState<number | null>(null);
  const preloadNext = preloadIndex === state.index;
  const setPreloadNext = () => setPreloadIndex(stored.index);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const autoplaying = isAutoplaying(state);
  const multiple = count > 1;
  const visibleMounted = slidesToMount(state, preloadNext);

  // The slide clock starts when the slide's entrance does (never cut the animation off), and a
  // new slide resets it. Reduced motion has no entrance to wait for.
  const [startedIndex, setStartedIndex] = useState<number | null>(null);
  const [lastIndex, setLastIndex] = useState(stored.index);
  if (stored.index !== lastIndex) {
    setLastIndex(stored.index);
    setStartedIndex(null);
  }
  const entranceStarted = reducedMotion || startedIndex === stored.index;

  useEffect(() => {
    if (!autoplaying || !entranceStarted) return;
    const index = stored.index;
    const preload = window.setTimeout(() => setPreloadIndex(index), AUTOPLAY_INTERVAL_MS - PRELOAD_LEAD_MS);
    const tick = window.setTimeout(() => dispatch({ type: "tick" }), AUTOPLAY_INTERVAL_MS);
    return () => {
      window.clearTimeout(preload);
      window.clearTimeout(tick);
    };
  }, [autoplaying, entranceStarted, stored.index]);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!multiple || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      dispatch({ type: "next" });
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      dispatch({ type: "prev" });
    }
  }

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    if (!touch) return;
    touchStart.current = { x: touch.clientX, y: touch.clientY };
    dispatch({ type: "hold", reason: "touch" });
    setPreloadNext();
  }

  function handleTouchEnd(event: TouchEvent<HTMLElement>) {
    const start = touchStart.current;
    const touch = event.changedTouches[0];
    touchStart.current = null;
    dispatch({ type: "release", reason: "touch" });
    if (!start || !touch || !multiple) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) dispatch({ type: dx < 0 ? "next" : "prev" });
  }

  return (
    <section
      aria-roledescription={multiple ? "carousel" : undefined}
      aria-label="Sorotan"
      data-testid="hero-carousel"
      data-hero-under-header
      data-index={state.index}
      data-autoplay={autoplaying ? "on" : "off"}
      className="relative -mt-14 h-[620px] w-full touch-pan-y overflow-hidden bg-black md:h-[85vh]"
      onKeyDown={handleKeyDown}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") dispatch({ type: "hold", reason: "hover" });
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") dispatch({ type: "release", reason: "hover" });
      }}
      onFocus={(event) => {
        setPreloadNext();
        // Keyboard focus holds autoplay (WAI-ARIA carousel); a mouse click on a dot does not.
        if (event.target instanceof Element && event.target.matches(":focus-visible")) dispatch({ type: "hold", reason: "focus" });
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) dispatch({ type: "release", reason: "focus" });
      }}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={() => {
        touchStart.current = null;
        dispatch({ type: "release", reason: "touch" });
      }}
    >
      {/* Controls first in the DOM: the pause button is the first stop for keyboard and screen
          reader users (WAI-ARIA carousel pattern); they are positioned absolutely either way. */}
      {multiple && (
        <>
          <div className="absolute inset-x-0 bottom-3 z-20 flex items-center justify-center gap-1 md:bottom-5">
            <button
              type="button"
              onClick={() => dispatch({ type: "togglePlay" })}
              aria-label={isPlayIntended(state) ? "Jeda slide otomatis" : "Putar slide otomatis"}
              disabled={state.reducedMotion}
              data-testid="hero-pause"
              className="flex size-11 items-center justify-center text-ink disabled:invisible"
            >
              <span className={cn(VIDEO_CONTROL_FACE, "size-8")}>
                {isPlayIntended(state) ? <Pause className="size-3.5" strokeWidth={1.2} fill="currentColor" aria-hidden="true" /> : <Play className="ml-0.5 size-3.5" strokeWidth={1.2} fill="currentColor" aria-hidden="true" />}
              </span>
            </button>
            {slides.map((slide, index) => (
              <button
                key={slide.id}
                type="button"
                onClick={() => dispatch({ type: "goTo", index })}
                onPointerEnter={() => setPreloadNext()}
                aria-label={`Tampilkan ${slideLabel(index, count).toLowerCase()}`}
                aria-current={index === state.index ? "true" : undefined}
                data-testid="hero-dot"
                className="flex size-11 items-center justify-center"
              >
                <span className={cn("block size-2 border border-ink", index === state.index ? "bg-ink" : "bg-bg/85")} />
              </button>
            ))}
          </div>
          {(
            [
              { label: "Slide sebelumnya", Icon: ChevronLeft, side: "left-3", type: "prev" },
              { label: "Slide berikutnya", Icon: ChevronRight, side: "right-3", type: "next" },
            ] as const
          ).map(({ label, Icon, side, type }) => (
            <button
              key={type}
              type="button"
              aria-label={label}
              onClick={() => dispatch({ type })}
              onPointerEnter={() => setPreloadNext()}
              className={cn("absolute top-1/2 z-20 hidden size-11 -translate-y-1/2 items-center justify-center bg-bg/85 text-ink md:flex", side)}
            >
              <Icon className="size-5" strokeWidth={1.4} aria-hidden="true" />
            </button>
          ))}
        </>
      )}
      {/* Legibility scrim for the transparent header; above the media, under the header and the
          controls, and never in the way of a click. */}
      <div aria-hidden="true" data-testid="hero-header-scrim" className="pointer-events-none absolute inset-x-0 top-0 z-[15] h-[140px] bg-gradient-to-b from-black/[0.28] to-transparent" />
      <div className="absolute inset-0" aria-live={multiple && !autoplaying ? "polite" : "off"}>
        {slides.map((slide, index) => {
          const active = index === state.index;
          const light = slide.textTone === "light";
          const Heading = index === 0 ? "h1" : "h2";
          return (
            <HeroSlideFrame
              key={slide.id}
              active={active}
              onEntranceStart={() => setStartedIndex(index)}
              role={multiple ? "group" : undefined}
              aria-roledescription={multiple ? "slide" : undefined}
              aria-label={multiple ? slideLabel(index, count) : undefined}
              aria-hidden={active ? undefined : true}
              inert={!active}
              data-testid="hero-slide"
              data-active={active ? "true" : "false"}
              className={cn(
                "absolute inset-0 transition-opacity duration-300 motion-reduce:transition-none",
                // The outgoing slide stays opaque until the incoming one has faded in over it, so
                // the black carousel background never shows through mid-crossfade.
                active ? "z-10 opacity-100" : "z-0 opacity-0 delay-300",
              )}
            >
              {/* Clipped wrapper: the zoom never spills and the box never changes size. */}
              <div className="absolute inset-0 overflow-hidden">
                <div className="hero-media-layer absolute inset-0" data-testid="hero-media">
                  {visibleMounted.has(index) &&
                    (slide.video ? (
                      <HeroSlideVideo slide={slide} base={base} active={active} paused={!isPlayIntended(state)} priority={index === 0} />
                    ) : slide.image ? (
                      <HeroPicture image={slide.image} base={base} priority={index === 0} />
                    ) : null)}
                </div>
              </div>
              {(slide.image || slide.video) && (
                <div
                  aria-hidden="true"
                  className={cn("absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t to-transparent", light ? "from-black/35" : "from-white/30")}
                />
              )}
              <div className={cn("absolute inset-0 flex flex-col justify-end gap-3 px-4 pt-20 md:px-10", "hero-text-layer", multiple ? "pb-16 md:pb-20" : "pb-6 md:pb-10", POSITION_CLASSES[slide.textPosition])}>
                <div className={cn("flex max-w-xl flex-col gap-2", POSITION_CLASSES[slide.textPosition])}>
                  {slide.eyebrow && <Eyebrow className={cn(light && "text-white", TEXT_COLOR_CLASSES[slide.textColor])}>{slide.eyebrow}</Eyebrow>}
                  <Heading className={cn("font-serif text-[40px] leading-[1.05] font-light whitespace-pre-line md:text-[56px]", light ? "text-white" : "text-ink", TEXT_COLOR_CLASSES[slide.textColor])}>
                    {slide.title}
                  </Heading>
                  {slide.subtitle && <p className={cn("text-[15px] leading-relaxed", light ? "text-white/90" : "text-ink-soft")}>{slide.subtitle}</p>}
                </div>
                {slide.ctaLabel && (
                  <HeroCtaLink
                    href={slide.ctaHref}
                    className={cn(
                      "w-full md:w-auto md:min-w-[260px]",
                      light &&
                        "border-white text-white can-hover:border-white can-hover:bg-white can-hover:text-ink focus-visible:border-white focus-visible:bg-white focus-visible:text-ink active:border-white active:bg-white active:text-ink",
                    )}
                  >
                    {slide.ctaLabel}
                  </HeroCtaLink>
                )}
              </div>
            </HeroSlideFrame>
          );
        })}
      </div>

    </section>
  );
}
