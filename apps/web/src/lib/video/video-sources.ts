// Which transcoded files a <video> lists (docs/plans/hero-carousel-and-product-video.md §4-5).
// Pure, shared by the hero carousel and the PDP gallery.

export interface VideoRendition {
  file: string;
  mime: string;
  width: number;
  height: number;
}

export interface VideoSource {
  src: string;
  type: string;
}

/** Short-edge target: 720 on phones, 1080 from `md`. */
export function targetShortEdge(wide: boolean): number {
  return wide ? 1080 : 720;
}

/** One file per container (WebM first: smaller, and browsers take the first type they can play;
 * Safari skips it for the MP4). Per container, the largest rendition whose short edge fits the
 * target, else the smallest one there is. */
export function pickVideoSources(base: string, storageKey: string, renditions: readonly VideoRendition[], options: { wide: boolean }): VideoSource[] {
  const target = targetShortEdge(options.wide);
  const sources: VideoSource[] = [];
  for (const mime of ["video/webm", "video/mp4"]) {
    const ofType = renditions
      .filter((rendition) => rendition.mime === mime)
      .sort((a, b) => Math.min(a.width, a.height) - Math.min(b.width, b.height));
    if (ofType.length === 0) continue;
    const fitting = ofType.filter((rendition) => Math.min(rendition.width, rendition.height) <= target);
    const chosen = fitting.length > 0 ? fitting[fitting.length - 1]! : ofType[0]!;
    sources.push({ src: `${base}/${storageKey}/${chosen.file}`, type: mime });
  }
  return sources;
}

/** The MP4 with the largest short edge (JSON-LD contentUrl: the most widely playable file). */
export function largestMp4(renditions: readonly VideoRendition[]): VideoRendition | null {
  const mp4 = renditions.filter((rendition) => rendition.mime === "video/mp4");
  return mp4.sort((a, b) => Math.min(b.width, b.height) - Math.min(a.width, a.height))[0] ?? null;
}

/** Videos start by themselves only when the shopper has not asked for less motion or less data. */
export function mayAutoplayVideo(env: { reducedMotion: boolean; saveData: boolean }): boolean {
  return !env.reducedMotion && !env.saveData;
}

/** PDP gallery autoplay decision (docs: PDP video autoplay). Plays only while the slide is the
 * active one, at least 60% in view, the tab is visible and (for the first slide) the page is
 * idle; never by itself under reduced motion / Save-Data (a tap on play is then the shopper's
 * own request); never again after the shopper paused until they press play. */
export function shouldPlayGalleryVideo(state: {
  active: boolean;
  visible: boolean;
  documentHidden: boolean;
  idle: boolean;
  reducedMotion: boolean;
  saveData: boolean;
  /** The shopper pressed play (or tapped the poster): motion preferences no longer block. */
  userRequested: boolean;
  userPaused: boolean;
  autoplayRefused: boolean;
}): boolean {
  if (!state.active || !state.visible || state.documentHidden || state.userPaused) return false;
  if (state.userRequested) return true;
  return state.idle && !state.autoplayRefused && mayAutoplayVideo(state);
}

/** Label of the small pause/play toggle (WCAG 2.2.2). */
export function videoToggleLabel(playing: boolean): "Jeda video" | "Putar video" {
  return playing ? "Jeda video" : "Putar video";
}
