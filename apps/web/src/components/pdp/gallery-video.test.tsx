// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ProductGalleryItem } from "@/lib/content/product-view";
import { GalleryVideo } from "./gallery-video";

const item = {
  id: "v1",
  storageKey: "products/p1/poster",
  altText: "Video Gamis",
  width: 800,
  height: 1200,
  colorId: null,
  video: { storageKey: "videos/v1", durationMs: 5000, renditions: [{ file: "720.mp4", mime: "video/mp4", width: 720, height: 1280 }] },
} as ProductGalleryItem & { video: NonNullable<ProductGalleryItem["video"]> };

let reduced = false;
const play = vi.fn(() => Promise.resolve());
const pause = vi.fn();

beforeEach(() => {
  reduced = false;
  play.mockClear();
  pause.mockClear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  HTMLMediaElement.prototype.play = play;
  HTMLMediaElement.prototype.pause = pause;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function mount(signal = 0) {
  const view = render(<GalleryVideo item={item} storageBaseUrl="https://cdn.example.test" firstSlide={false} playSignal={signal} />);
  await act(async () => {});
  const rerender = (next: number) => view.rerender(<GalleryVideo item={item} storageBaseUrl="https://cdn.example.test" firstSlide={false} playSignal={next} />);
  return { ...view, rerender };
}

const player = () => screen.getByTestId("gallery-video-player");

describe("GalleryVideo tap-to-pause", () => {
  test("playing: the video is the one control, named 'Jeda video'; no corner toggle, no big button", async () => {
    await mount();
    expect(player()).toHaveAttribute("role", "button");
    expect(player()).toHaveAttribute("aria-label", "Jeda video");
    expect(player()).toHaveAttribute("tabindex", "0");
    expect(screen.queryByTestId("gallery-video-toggle")).toBeNull();
    expect(screen.queryByTestId("gallery-video-play")).toBeNull();
    expect(play).toHaveBeenCalled();
  });

  test("a tap (the gallery's signal) pauses and shows the big play button; another tap plays again", async () => {
    const { rerender } = await mount();
    await act(async () => rerender(1));
    expect(player()).toHaveAttribute("aria-label", "Putar video");
    expect(screen.getByTestId("gallery-video-play")).toBeInTheDocument();
    expect(pause).toHaveBeenCalled();
    play.mockClear();
    await act(async () => rerender(2));
    expect(player()).toHaveAttribute("aria-label", "Jeda video");
    expect(screen.queryByTestId("gallery-video-play")).toBeNull();
    expect(play).toHaveBeenCalled();
  });

  test("Enter and Space toggle from the keyboard", async () => {
    await mount();
    fireEvent.keyDown(player(), { key: "Enter" });
    expect(player()).toHaveAttribute("aria-label", "Putar video");
    fireEvent.keyDown(player(), { key: " " });
    expect(player()).toHaveAttribute("aria-label", "Jeda video");
    fireEvent.keyDown(player(), { key: "a" });
    expect(player()).toHaveAttribute("aria-label", "Jeda video");
  });

  test("a manual pause stays paused when the video leaves and re-enters view", async () => {
    let notify: (inView: boolean) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          notify = (inView) => callback([{ isIntersecting: inView }]);
        }
        observe() {
          notify(true);
        }
        disconnect() {}
      },
    );
    await mount();
    fireEvent.keyDown(player(), { key: "Enter" });
    play.mockClear();
    await act(async () => notify(false));
    await act(async () => notify(true));
    expect(play).not.toHaveBeenCalled();
    expect(player()).toHaveAttribute("aria-label", "Putar video");
  });

  test("under reduced motion nothing plays: the big play button shows, and a tap plays", async () => {
    reduced = true;
    const { rerender } = await mount();
    expect(screen.queryByTestId("gallery-video-player")).toBeNull();
    expect(screen.getByTestId("gallery-video-play")).toHaveAccessibleName("Putar video");
    expect(play).not.toHaveBeenCalled();
    await act(async () => rerender(1));
    expect(player()).toHaveAttribute("aria-label", "Jeda video");
    expect(screen.queryByTestId("gallery-video-play")).toBeNull();
    expect(play).toHaveBeenCalled();
  });

  test("the big play button plays on click", async () => {
    reduced = true;
    await mount();
    fireEvent.click(screen.getByTestId("gallery-video-play"));
    expect(player()).toHaveAttribute("aria-label", "Jeda video");
  });
});
