// The homepage hero carousel's state machine (docs/plans/hero-carousel-and-product-video.md §4).
// Pure reducer: the component only dispatches events and reads `isAutoplaying`.

export const AUTOPLAY_INTERVAL_MS = 6000;
/** How long before a slide shows that its media starts loading. */
export const PRELOAD_LEAD_MS = 1500;

/** Why autoplay is held right now. Several can hold at once; autoplay resumes when none do. */
export type PauseReason = "hover" | "focus" | "touch" | "hidden";

export interface CarouselState {
  index: number;
  count: number;
  /** Transient holds (hover, focus inside, a finger down, the tab hidden). */
  holds: readonly PauseReason[];
  /** The pause button: stays paused until the shopper presses play again. */
  userPaused: boolean;
  /** prefers-reduced-motion: no autoplay at all. */
  reducedMotion: boolean;
  /** Every slide shown so far: its media stays mounted (already downloaded). */
  visited: readonly number[];
}

export type CarouselEvent =
  | { type: "next" }
  | { type: "prev" }
  | { type: "goTo"; index: number }
  | { type: "tick" }
  | { type: "hold"; reason: PauseReason }
  | { type: "release"; reason: PauseReason }
  | { type: "togglePlay" }
  | { type: "setReducedMotion"; value: boolean };

export function initialCarouselState(count: number, options: { reducedMotion?: boolean } = {}): CarouselState {
  return { index: 0, count: Math.max(0, count), holds: [], userPaused: false, reducedMotion: options.reducedMotion ?? false, visited: [0] };
}

function wrap(index: number, count: number): number {
  if (count <= 0) return 0;
  return ((index % count) + count) % count;
}

export function isAutoplaying(state: CarouselState): boolean {
  return state.count > 1 && !state.reducedMotion && !state.userPaused && state.holds.length === 0;
}

/** Whether the pause button shows "playing" (what the shopper controls), independent of transient
 * holds: hovering does not flip the button. */
export function isPlayIntended(state: CarouselState): boolean {
  return state.count > 1 && !state.reducedMotion && !state.userPaused;
}

function moveTo(state: CarouselState, index: number): CarouselState {
  if (index === state.index) return state;
  return { ...state, index, visited: state.visited.includes(index) ? state.visited : [...state.visited, index] };
}

export function carouselReducer(state: CarouselState, event: CarouselEvent): CarouselState {
  switch (event.type) {
    case "next":
      return state.count > 1 ? moveTo(state, wrap(state.index + 1, state.count)) : state;
    case "prev":
      return state.count > 1 ? moveTo(state, wrap(state.index - 1, state.count)) : state;
    case "goTo": {
      if (!Number.isInteger(event.index) || event.index < 0 || event.index >= state.count) return state;
      return moveTo(state, event.index);
    }
    case "tick":
      return isAutoplaying(state) ? moveTo(state, wrap(state.index + 1, state.count)) : state;
    case "hold":
      return state.holds.includes(event.reason) ? state : { ...state, holds: [...state.holds, event.reason] };
    case "release":
      return state.holds.includes(event.reason) ? { ...state, holds: state.holds.filter((reason) => reason !== event.reason) } : state;
    case "togglePlay":
      return state.count > 1 ? { ...state, userPaused: !state.userPaused } : state;
    case "setReducedMotion":
      return state.reducedMotion === event.value ? state : { ...state, reducedMotion: event.value };
  }
}

/** Slides whose media may be in the DOM: the current one, every one already shown, and the
 * neighbours once `preloadNext` is set (shortly before the next shows, or as soon as the shopper
 * reaches for the controls). Everything else stays an empty box: nothing downloads for it. */
export function slidesToMount(state: Pick<CarouselState, "index" | "count" | "visited">, preloadNext: boolean): Set<number> {
  const mounted = new Set(state.visited);
  if (state.count === 0) return mounted;
  mounted.add(state.index);
  if (preloadNext && state.count > 1) {
    mounted.add(wrap(state.index + 1, state.count));
    mounted.add(wrap(state.index - 1, state.count));
  }
  return mounted;
}

/** "Slide 2 dari 3". */
export function slideLabel(index: number, count: number): string {
  return `Slide ${index + 1} dari ${count}`;
}
