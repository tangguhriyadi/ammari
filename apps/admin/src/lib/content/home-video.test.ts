import { describe, expect, test } from "vitest";
import { emptyHomeVideoItem } from "./home-video";
import { emptyHeroSlide } from "./hero-slide";

describe("emptyHomeVideoItem", () => {
  test("returns a blank item carrying the given client key", () => {
    expect(emptyHomeVideoItem("k1")).toEqual({ key: "k1", videoId: null, description: "", linkedProductId: null });
  });
});

describe("emptyHeroSlide", () => {
  test("returns an active blank image slide with the given id", () => {
    expect(emptyHeroSlide("s1")).toMatchObject({ id: "s1", isActive: true, mediaKind: "image", image: null, videoId: null, title: "" });
  });
});
