"use client";

import { useEffect, useReducer, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import { useDocumentHidden, useMediaQuery, usePrefersReducedMotion, useSaveData } from "@/lib/use-media-preferences";
import { cn } from "@ammari/ui";
import type { ResolvedHeroSlide } from "@/lib/content/homepage-resolve";
import {
  AUTOPLAY_INTERVAL_MS,
  PRELOAD_LEAD_MS,
  carouselReducer,
  initialCarouselState,
  isAutoplaying,
  slideLabel,
  slidesToMount,
} from "@/lib/carousel/carousel-state";
import { mayAutoplayVideo, pickVideoSources } from "@/lib/video/video-sources";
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
function HeroSlideVideo({ slide, base, active, priority }: { slide: ResolvedHeroSlide; base: string; active: boolean; priority: boolean }) {
  const video = slide.video!;
  const reducedMotion = usePrefersReducedMotion();
  const saveData = useSaveData();
  const wide = useMediaQuery(HERO_DESKTOP_MEDIA);
  const play = active && mayAutoplayVideo({ reducedMotion, saveData });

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
export function HeroCarousel({ slides, base, fallbackHeading }: { slides: ResolvedHeroSlide[]; base: string; fallbackHeading: string }) {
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
  const headlineIsH1 = Boolean(slides[0]?.title);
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
      {!headlineIsH1 && <h1 className="sr-only">{fallbackHeading}</h1>}
      {/* Slide dots: the only on-screen control. Autoplay needs no pause button (WCAG 2.2.2): it
          holds while hovered, focused inside or touched, and any navigation ends it for the visit.
          First in the DOM so keyboard users reach them before the slide content. */}
      {multiple && (
        <div className="absolute inset-x-0 bottom-10 z-20 flex items-center justify-center md:bottom-11">
          {slides.map((slide, index) => (
            <button
              key={slide.id}
              type="button"
              onClick={() => dispatch({ type: "goTo", index })}
              onPointerEnter={() => setPreloadNext()}
              aria-label={slideLabel(index, count)}
              aria-current={index === state.index ? "true" : undefined}
              data-testid="hero-dot"
              // 24px hit area; the 3px side overlap leaves exactly 10px between the 8px circles.
              className="-mx-[3px] flex size-6 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-white"
            >
              <span
                className={cn(
                  "block size-2 rounded-full shadow-[0_0_2px_rgb(0_0_0/0.35)]",
                  index === state.index ? "bg-white" : "border border-white/70 bg-transparent",
                )}
              />
            </button>
          ))}
        </div>
      )}
      {/* Legibility scrim for the transparent header; above the media, under the header and the
          controls, and never in the way of a click. */}
      <div aria-hidden="true" data-testid="hero-header-scrim" className="pointer-events-none absolute inset-x-0 top-0 z-[15] h-[140px] bg-gradient-to-b from-black/[0.28] to-transparent" />
      <div className="absolute inset-0" aria-live={multiple && !autoplaying ? "polite" : "off"}>
        {slides.map((slide, index) => {
          const active = index === state.index;
          const light = slide.textTone === "light";
          // One h1 per page: the first slide's headline when it has one, else a hidden one above
          // (`fallbackHeading`) and every visible headline is an h2.
          const Heading = index === 0 && headlineIsH1 ? "h1" : "h2";
          const hasText = Boolean(slide.eyebrow || slide.title || slide.subtitle);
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
                      <HeroSlideVideo slide={slide} base={base} active={active} priority={index === 0} />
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
                {hasText && (
                <div className={cn("flex max-w-xl flex-col gap-2", POSITION_CLASSES[slide.textPosition])} data-testid="hero-text-block">
                  {slide.eyebrow && <Eyebrow className={cn(light && "text-white", TEXT_COLOR_CLASSES[slide.textColor])}>{slide.eyebrow}</Eyebrow>}
                  {slide.title && (
                  <Heading className={cn("font-serif text-[40px] leading-[1.05] font-light whitespace-pre-line md:text-[56px]", light ? "text-white" : "text-ink", TEXT_COLOR_CLASSES[slide.textColor])}>
                    {slide.title}
                  </Heading>
                  )}
                  {slide.subtitle && <p className={cn("text-[15px] leading-relaxed", light ? "text-white/90" : "text-ink-soft")}>{slide.subtitle}</p>}
                </div>
                )}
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
