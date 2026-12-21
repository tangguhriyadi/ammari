import { describe, expect, test } from "vitest";
import { largestMp4, mayAutoplayVideo, pickVideoSources, shouldPlayGalleryVideo, videoToggleLabel } from "./video-sources";

const RENDITIONS = [
  { file: "720.mp4", mime: "video/mp4", width: 720, height: 1280 },
  { file: "1080.mp4", mime: "video/mp4", width: 1080, height: 1920 },
  { file: "720.webm", mime: "video/webm", width: 720, height: 1280 },
  { file: "1080.webm", mime: "video/webm", width: 1080, height: 1920 },
];

describe("pickVideoSources", () => {
  test("WebM first, then MP4; 720 on phones, 1080 on wide screens", () => {
    expect(pickVideoSources("https://img", "v/1", RENDITIONS, { wide: false })).toEqual([
      { src: "https://img/v/1/720.webm", type: "video/webm" },
      { src: "https://img/v/1/720.mp4", type: "video/mp4" },
    ]);
    expect(pickVideoSources("https://img", "v/1", RENDITIONS, { wide: true }).map((source) => source.src)).toEqual(["https://img/v/1/1080.webm", "https://img/v/1/1080.mp4"]);
  });

  test("MP4 only (WebM switched off) and a small source with only one size", () => {
    const mp4Only = RENDITIONS.filter((rendition) => rendition.mime === "video/mp4");
    expect(pickVideoSources("b", "k", mp4Only, { wide: true })).toEqual([{ src: "b/k/1080.mp4", type: "video/mp4" }]);
    const small = [{ file: "720.mp4", mime: "video/mp4", width: 480, height: 854 }];
    expect(pickVideoSources("b", "k", small, { wide: true })).toEqual([{ src: "b/k/720.mp4", type: "video/mp4" }]);
  });

  test("largestMp4 is the JSON-LD contentUrl file", () => {
    expect(largestMp4(RENDITIONS)?.file).toBe("1080.mp4");
    expect(largestMp4(RENDITIONS.filter((rendition) => rendition.mime === "video/webm"))).toBeNull();
  });

  test("no autoplay with reduced motion or Save-Data", () => {
    expect(mayAutoplayVideo({ reducedMotion: false, saveData: false })).toBe(true);
    expect(mayAutoplayVideo({ reducedMotion: true, saveData: false })).toBe(false);
    expect(mayAutoplayVideo({ reducedMotion: false, saveData: true })).toBe(false);
  });
});

describe("shouldPlayGalleryVideo", () => {
  const base = { active: true, visible: true, documentHidden: false, idle: true, reducedMotion: false, saveData: false, userRequested: false, userPaused: false, autoplayRefused: false };
  test("plays when active and visible", () => expect(shouldPlayGalleryVideo(base)).toBe(true));
  test("not when off screen, inactive or the tab is hidden", () => {
    expect(shouldPlayGalleryVideo({ ...base, visible: false })).toBe(false);
    expect(shouldPlayGalleryVideo({ ...base, active: false })).toBe(false);
    expect(shouldPlayGalleryVideo({ ...base, documentHidden: true })).toBe(false);
  });
  test("first slide waits for idle", () => expect(shouldPlayGalleryVideo({ ...base, idle: false })).toBe(false));
  test("reduced motion and Save-Data block autoplay, a tap on play still plays", () => {
    expect(shouldPlayGalleryVideo({ ...base, reducedMotion: true })).toBe(false);
    expect(shouldPlayGalleryVideo({ ...base, saveData: true })).toBe(false);
    expect(shouldPlayGalleryVideo({ ...base, reducedMotion: true, userRequested: true })).toBe(true);
  });
  test("a manual pause holds until play is pressed again; a refused autoplay stays on the poster", () => {
    expect(shouldPlayGalleryVideo({ ...base, userPaused: true })).toBe(false);
    expect(shouldPlayGalleryVideo({ ...base, userRequested: true, userPaused: true })).toBe(false);
    expect(shouldPlayGalleryVideo({ ...base, autoplayRefused: true })).toBe(false);
  });
});

test("videoToggleLabel", () => {
  expect(videoToggleLabel(true)).toBe("Jeda video");
  expect(videoToggleLabel(false)).toBe("Putar video");
});
