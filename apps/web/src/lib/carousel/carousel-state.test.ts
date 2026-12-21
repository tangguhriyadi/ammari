import { describe, expect, test } from "vitest";
import { carouselReducer, initialCarouselState, isAutoplaying, slideLabel, slidesToMount, type CarouselEvent, type CarouselState } from "./carousel-state";

function run(state: CarouselState, ...events: CarouselEvent[]): CarouselState {
  return events.reduce(carouselReducer, state);
}

describe("carousel state machine", () => {
  test("next/prev wrap around; goTo ignores out-of-range indexes", () => {
    const start = initialCarouselState(3);
    expect(run(start, { type: "next" }, { type: "next" }, { type: "next" }).index).toBe(0);
    expect(run(start, { type: "prev" }).index).toBe(2);
    expect(run(start, { type: "goTo", index: 2 }).index).toBe(2);
    expect(run(start, { type: "goTo", index: 3 }).index).toBe(0);
    expect(run(start, { type: "goTo", index: -1 }).index).toBe(0);
  });

  test("a tick advances only while autoplaying", () => {
    const start = initialCarouselState(3);
    expect(isAutoplaying(start)).toBe(true);
    expect(run(start, { type: "tick" }).index).toBe(1);
    expect(run(start, { type: "hold", reason: "hover" }, { type: "tick" }).index).toBe(0);
  });

  test("holds stack: autoplay resumes only when every reason is released", () => {
    const held = run(initialCarouselState(3), { type: "hold", reason: "hover" }, { type: "hold", reason: "focus" }, { type: "hold", reason: "hover" });
    expect(held.holds).toEqual(["hover", "focus"]);
    const halfReleased = run(held, { type: "release", reason: "hover" });
    expect(isAutoplaying(halfReleased)).toBe(false);
    expect(isAutoplaying(run(halfReleased, { type: "release", reason: "focus" }))).toBe(true);
  });

  test("any shopper navigation stops autoplay for good; an autoplay tick does not", () => {
    const start = initialCarouselState(3);
    expect(isAutoplaying(run(start, { type: "tick" }))).toBe(true);
    for (const event of [{ type: "next" }, { type: "prev" }, { type: "goTo", index: 2 }] as const) {
      const after = run(start, event);
      expect(after.stopped).toBe(true);
      expect(isAutoplaying(after)).toBe(false);
      expect(run(after, { type: "tick" }).index).toBe(after.index);
      expect(isAutoplaying(run(after, { type: "hold", reason: "hover" }, { type: "release", reason: "hover" }))).toBe(false);
    }
    // Clicking the dot of the slide already showing is not a navigation.
    expect(isAutoplaying(run(start, { type: "goTo", index: 0 }))).toBe(true);
  });

  test("hidden tab and touch hold autoplay too", () => {
    expect(isAutoplaying(run(initialCarouselState(2), { type: "hold", reason: "hidden" }))).toBe(false);
    expect(isAutoplaying(run(initialCarouselState(2), { type: "hold", reason: "touch" }))).toBe(false);
  });

  test("prefers-reduced-motion stops autoplay entirely; manual navigation still works", () => {
    const reduced = run(initialCarouselState(3), { type: "setReducedMotion", value: true });
    expect(isAutoplaying(reduced)).toBe(false);
    expect(run(reduced, { type: "tick" }).index).toBe(0);
    expect(run(reduced, { type: "next" }).index).toBe(1);
  });

  test("a single slide never autoplays or moves", () => {
    const one = initialCarouselState(1);
    expect(isAutoplaying(one)).toBe(false);
    expect(run(one, { type: "next" }, { type: "tick" }, { type: "prev" }).index).toBe(0);
  });

  test("only the current slide's media mounts, plus its neighbours once preloading; shown ones stay", () => {
    const start = initialCarouselState(4);
    expect([...slidesToMount(start, false)]).toEqual([0]);
    expect([...slidesToMount(start, true)].sort()).toEqual([0, 1, 3]);
    const moved = run(start, { type: "goTo", index: 2 });
    expect(moved.visited).toEqual([0, 2]);
    expect([...slidesToMount(moved, false)].sort()).toEqual([0, 2]);
  });

  test("slide labels read in Indonesian", () => {
    expect(slideLabel(0, 3)).toBe("Slide 1 dari 3");
  });
});
