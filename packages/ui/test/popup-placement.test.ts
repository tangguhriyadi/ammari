import { describe, expect, test } from "vitest";
import { choosePopupPlacement } from "../src/lib/popup-placement";

// A 44px field (min-h-11) and the list's max height (max-h-60 = 240px), with the 4px gap (mt-1/mb-1).
const LIST = 240;
const field = (top: number) => ({ top, bottom: top + 44 });

describe("choosePopupPlacement", () => {
  test("opens below when the list fits below", () => {
    expect(choosePopupPlacement(field(100), LIST, { top: 0, bottom: 844 })).toBe("below");
  });

  test("fits exactly below (gap included): stays below", () => {
    // 844 - 556 - 44 - 4 = 240
    expect(choosePopupPlacement(field(556), LIST, { top: 0, bottom: 844 })).toBe("below");
    expect(choosePopupPlacement(field(557), LIST, { top: 0, bottom: 844 })).toBe("above");
  });

  test("flips above near the bottom of the viewport (390x844 phone)", () => {
    expect(choosePopupPlacement(field(760), LIST, { top: 0, bottom: 844 })).toBe("above");
  });

  test("measures against the clipping container, not only the viewport (a dialog ending at 500)", () => {
    // Plenty of viewport below, but the dialog's own bottom edge leaves 52px.
    expect(choosePopupPlacement(field(400), LIST, { top: 150, bottom: 500 })).toBe("above");
  });

  test("fits nowhere: opens on the roomier side", () => {
    expect(choosePopupPlacement(field(200), LIST, { top: 100, bottom: 420 })).toBe("below"); // 172 below vs 96 above
    expect(choosePopupPlacement(field(300), LIST, { top: 100, bottom: 420 })).toBe("above"); // 72 below vs 196 above
  });

  test("equal room on both sides keeps it below", () => {
    expect(choosePopupPlacement(field(100), LIST, { top: 0, bottom: 244 })).toBe("below");
  });

  test("a short list (few matches) that fits below never flips", () => {
    expect(choosePopupPlacement(field(760), 36, { top: 0, bottom: 844 })).toBe("below");
  });
});
