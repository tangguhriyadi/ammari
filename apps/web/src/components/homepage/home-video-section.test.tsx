// @vitest-environment jsdom
import { act, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ResolvedHomeVideo, ResolvedHomeVideoItem } from "@/lib/content/homepage-resolve";
import { HomeVideoSection, homeVideoAspect } from "./home-video-section";

// The homepage "Video" section (docs/plans/hero-carousel-and-product-video.md §14). jsdom has no
// layout, so the responsive layout is asserted through its classes (stacked below `md`, a row or
// two columns from `md`); the real boxes are covered by e2e/home-video.spec.ts at 390 and 1280.

const base = "https://cdn.example.test";

function clip(id: string, overrides: Partial<ResolvedHomeVideoItem> = {}): ResolvedHomeVideoItem {
  return {
    id,
    description: `Deskripsi ${id}`,
    href: null,
    productName: null,
    storageKey: `local/videos/${id}`,
    renditions: [
      { file: "720.mp4", mime: "video/mp4", width: 720, height: 1280 },
      { file: "1080.mp4", mime: "video/mp4", width: 1080, height: 1920 },
      { file: "720.webm", mime: "video/webm", width: 720, height: 1280 },
    ],
    posterStorageKey: `local/videos/${id}/poster-a`,
    posterWidth: 1080,
    posterHeight: 1920,
    width: 1080,
    height: 1920,
    durationMs: 12_000,
    uploadedAt: "2026-12-20T03:00:00.000Z",
    ...overrides,
  };
}

function section(count: number, overrides: Partial<ResolvedHomeVideo> = {}): ResolvedHomeVideo {
  return { title: "Lihat gerakannya", subtitle: "Bahan jatuh dan ringan", videos: Array.from({ length: count }, (_, i) => clip(`v${i + 1}`)), ...overrides };
}

let reduced = false;
const play = vi.fn(() => Promise.resolve());
const pause = vi.fn();

/** A controllable IntersectionObserver: tests decide what is near/visible. */
class FakeObserver {
  static instances: FakeObserver[] = [];
  elements: Element[] = [];
  constructor(
    private callback: (entries: Partial<IntersectionObserverEntry>[]) => void,
    public options: IntersectionObserverInit = {},
  ) {
    FakeObserver.instances.push(this);
  }
  observe(element: Element) {
    this.elements.push(element);
  }
  disconnect() {
    this.elements = [];
  }
  fire(isIntersecting: boolean, intersectionRatio = isIntersecting ? 1 : 0) {
    this.callback(this.elements.map((target) => ({ target, isIntersecting, intersectionRatio })));
  }
}

const sectionObserver = () => FakeObserver.instances.find((observer) => observer.options.rootMargin === "200px 0px")!;
const clipObservers = () => FakeObserver.instances.filter((observer) => observer.options.rootMargin === undefined && observer.elements.length > 0);

beforeEach(() => {
  reduced = false;
  FakeObserver.instances = [];
  play.mockReset();
  play.mockImplementation(() => Promise.resolve());
  pause.mockClear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  HTMLMediaElement.prototype.play = play;
  HTMLMediaElement.prototype.pause = pause;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HomeVideoSection layout", () => {
  test("is the #video section with an h2 title (never an h1), subtitle above, scroll margin like the other sections", () => {
    render(<HomeVideoSection section={section(2)} base={base} />);
    const region = screen.getByRole("region", { name: "Lihat gerakannya" });
    expect(region.id).toBe("video");
    expect(region.className).toMatch(/\bscroll-mt-14\b/);
    expect(screen.getByRole("heading", { level: 2, name: "Lihat gerakannya" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByText("Bahan jatuh dan ringan")).toBeTruthy();
  });

  test("without a title the section is still labelled, and renders no heading", () => {
    render(<HomeVideoSection section={section(2, { title: "", subtitle: "" })} base={base} />);
    expect(screen.getByRole("region", { name: "Video" })).toBeTruthy();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  test("2-3 clips: stacked full width below md, a centred equal-height row with a 24px gap from md", () => {
    for (const count of [2, 3]) {
      const { unmount } = render(<HomeVideoSection section={section(count)} base={base} />);
      expect(screen.getByTestId("home-video-section")).toHaveAttribute("data-layout", "row");
      const list = screen.getByTestId("home-video-list");
      // Mobile: a column 16px apart; md: a centred row 24px apart.
      for (const cls of ["flex", "flex-col", "gap-4", "md:flex-row", "md:justify-center", "md:gap-6"]) expect(list.className.split(" ")).toContain(cls);
      expect(list.style.getPropertyValue("--home-video-row-h")).toMatch(/^min\(600px, calc\(/);
      const items = screen.getAllByTestId("home-video-item");
      expect(items).toHaveLength(count);
      for (const item of items) {
        expect(item.className.split(" ")).toEqual(expect.arrayContaining(["w-full", "md:h-[var(--home-video-row-h)]", "md:w-auto"]));
        expect(item.style.aspectRatio).toBe(`${1080 / 1920} / 1`);
      }
      unmount();
    }
  });

  test("1 clip: two columns from md (clip at most 640px tall, its own aspect), text and 'Lihat produk' beside it", () => {
    render(<HomeVideoSection section={section(1, { videos: [clip("v1", { href: "/products/cyra", productName: "Cyra", width: 1920, height: 1080 })] })} base={base} />);
    expect(screen.getByTestId("home-video-section")).toHaveAttribute("data-layout", "single");
    const item = screen.getByTestId("home-video-item");
    expect(item.style.aspectRatio).toBe(`${1920 / 1080} / 1`);
    expect(item.style.getPropertyValue("--home-video-max-w")).toBe(`${Math.round(640 * (1920 / 1080))}px`);
    expect(item.className.split(" ")).toEqual(expect.arrayContaining(["w-full", "md:w-[min(100%,var(--home-video-max-w))]"]));
    expect(item.closest(".md\\:grid-cols-2")).not.toBeNull();
    const button = screen.getByTestId("home-video-product-button");
    expect(button).toHaveAttribute("href", "/products/cyra");
    expect(button.textContent).toBe("Lihat produk");
  });

  test("1 clip without a product: no 'Lihat produk' button, and the clip is not a link", () => {
    render(<HomeVideoSection section={section(1)} base={base} />);
    expect(screen.queryByTestId("home-video-product-button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("aspect: the video's own, else the poster's, else 9:16", () => {
    expect(homeVideoAspect({ width: 1920, height: 1080, posterWidth: 1, posterHeight: 1 })).toBeCloseTo(16 / 9);
    expect(homeVideoAspect({ width: null, height: null, posterWidth: 1000, posterHeight: 1000 })).toBe(1);
    expect(homeVideoAspect({ width: null, height: null, posterWidth: null, posterHeight: null })).toBe(9 / 16);
  });

  test("a clip linked to a product is one link labelled 'Lihat {name}'; others are not interactive", () => {
    render(<HomeVideoSection section={section(2, { videos: [clip("v1", { href: "/products/cyra", productName: "Cyra" }), clip("v2")] })} base={base} />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("aria-label", "Lihat Cyra");
    expect(links[0]).toHaveAttribute("href", "/products/cyra");
    // The label replaces the poster's alt, so the description rides along as the link's description.
    expect(document.getElementById(links[0]!.getAttribute("aria-describedby")!)?.textContent).toBe("Deskripsi v1");
    expect(within(links[0]!).getByTestId("home-video-item")).toBeTruthy();
  });
});

describe("HomeVideoSection playback", () => {
  test("the server HTML has the posters and no <video> (motion preferences are unknown there)", () => {
    const html = renderToString(<HomeVideoSection section={section(2)} base={base} />);
    expect(html).not.toContain("<video");
    expect(html).toContain(`${base}/local/videos/v1/poster-a/800.webp`);
  });

  test("muted, inline, looping, preload none, no controls and no buttons; sources attach only once the section is near", async () => {
    render(<HomeVideoSection section={section(2)} base={base} />);
    const videos = screen.getAllByTestId("home-video") as HTMLVideoElement[];
    expect(videos).toHaveLength(2);
    for (const video of videos) {
      expect(video.muted).toBe(true);
      expect(video.loop).toBe(true);
      expect(video.hasAttribute("playsinline")).toBe(true);
      expect(video.getAttribute("preload")).toBe("none");
      expect(video.hasAttribute("controls")).toBe(false);
      expect(video.hasAttribute("autoplay")).toBe(false);
      expect(video.getAttribute("aria-hidden")).toBe("true");
      expect(video.querySelectorAll("source")).toHaveLength(0);
    }
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    // Posters show first, with the clip's description as their text alternative.
    expect(screen.getAllByTestId("home-video-poster").map((img) => img.getAttribute("alt"))).toEqual(["Deskripsi v1", "Deskripsi v2"]);

    await act(async () => sectionObserver().fire(true));
    expect(screen.getByTestId("home-video-section")).toHaveAttribute("data-near", "true");
    const sources = [...videos[0]!.querySelectorAll("source")].map((source) => [source.getAttribute("type"), source.getAttribute("src")]);
    expect(sources).toEqual([
      ["video/webm", `${base}/local/videos/v1/720.webm`],
      ["video/mp4", `${base}/local/videos/v1/720.mp4`],
    ]);
    // Near is not visible: nothing plays yet.
    expect(play).not.toHaveBeenCalled();
  });

  test("plays only while at least 30% visible; pauses when scrolled away or the tab is hidden; resumes by itself", async () => {
    render(<HomeVideoSection section={section(1)} base={base} />);
    await act(async () => sectionObserver().fire(true));
    const [observer] = clipObservers();
    expect(observer!.options.threshold).toEqual([0, 0.3]);
    const item = screen.getByTestId("home-video-item");

    await act(async () => observer!.fire(true, 0.2));
    expect(item).toHaveAttribute("data-playing", "false");
    expect(play).not.toHaveBeenCalled();

    await act(async () => observer!.fire(true, 0.5));
    expect(item).toHaveAttribute("data-playing", "true");
    expect(play).toHaveBeenCalledTimes(1);

    pause.mockClear();
    await act(async () => observer!.fire(false));
    expect(item).toHaveAttribute("data-playing", "false");
    expect(pause).toHaveBeenCalled();

    await act(async () => observer!.fire(true, 1));
    expect(play).toHaveBeenCalledTimes(2);

    pause.mockClear();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(item).toHaveAttribute("data-playing", "false");
    expect(pause).toHaveBeenCalled();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(play).toHaveBeenCalledTimes(3);
  });

  test("prefers-reduced-motion: the poster only, no <video> and no observers for playback", async () => {
    reduced = true;
    render(<HomeVideoSection section={section(3)} base={base} />);
    expect(screen.queryAllByTestId("home-video")).toHaveLength(0);
    expect(screen.getAllByTestId("home-video-poster")).toHaveLength(3);
    await act(async () => sectionObserver().fire(true));
    expect(screen.queryAllByTestId("home-video")).toHaveLength(0);
    expect(play).not.toHaveBeenCalled();
  });

  test("autoplay refused by the browser: back to the poster, silently", async () => {
    play.mockImplementation(() => Promise.reject(new DOMException("blocked", "NotAllowedError")));
    render(<HomeVideoSection section={section(1)} base={base} />);
    await act(async () => sectionObserver().fire(true));
    await act(async () => clipObservers()[0]!.fire(true, 1));
    expect(screen.queryAllByTestId("home-video")).toHaveLength(0);
    expect(screen.getByTestId("home-video-poster")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
