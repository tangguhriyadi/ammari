/** Where a popup anchored to a field opens: under it (the default) or over it. */
export type PopupPlacement = "below" | "above";

/** A vertical span in viewport (client) coordinates, as getBoundingClientRect reports it. */
export interface VerticalBounds {
  top: number;
  bottom: number;
}

/** Opens below whenever the popup fits there. Otherwise it flips above only when there is more room
 * above than below, so a popup that fits nowhere opens on the roomier side and never jumps over the
 * field for a worse spot. `gap` is the space between the field and the popup (Tailwind mt-1/mb-1). */
export function choosePopupPlacement(field: VerticalBounds, popupHeight: number, boundary: VerticalBounds, gap = 4): PopupPlacement {
  const below = boundary.bottom - field.bottom - gap;
  if (popupHeight <= below) return "below";
  const above = field.top - boundary.top - gap;
  return above > below ? "above" : "below";
}

const CLIPS = /(auto|scroll|hidden|clip)/;

/** The part of the screen a popup positioned inside `element` can actually show: the visual
 * viewport (so an on-screen keyboard counts as no room), narrowed by every ancestor that clips its
 * overflow. A modal <dialog> is in the top layer, so nothing outside it clips; the walk stops there.
 * <body> and <html> are skipped: their overflow belongs to the viewport. */
export function visibleBounds(element: Element): VerticalBounds {
  const viewport = typeof window.visualViewport === "object" && window.visualViewport !== null ? window.visualViewport : null;
  let top = viewport ? viewport.offsetTop : 0;
  let bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
  for (let node = element.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const isDialog = node.tagName === "DIALOG";
    const style = getComputedStyle(node);
    if (isDialog || CLIPS.test(`${style.overflowY} ${style.overflowX}`)) {
      const rect = node.getBoundingClientRect();
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    if (isDialog) break;
  }
  return { top, bottom };
}
