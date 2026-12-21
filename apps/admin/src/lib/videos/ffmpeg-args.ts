// ffmpeg/ffprobe arguments for the transcode job (docs/plans/hero-carousel-and-product-video.md
// §3.2). Pure, so the exact commands are unit-tested and printable for the benchmark script.

export interface RenditionSpec {
  file: string;
  mime: "video/mp4" | "video/webm";
  /** Cap on the SHORT edge; never upscaled past the source. */
  shortEdge: 720 | 1080;
  codec: "h264" | "vp9";
}

export const RENDITIONS: readonly RenditionSpec[] = [
  { file: "720.mp4", mime: "video/mp4", shortEdge: 720, codec: "h264" },
  { file: "1080.mp4", mime: "video/mp4", shortEdge: 1080, codec: "h264" },
  { file: "720.webm", mime: "video/webm", shortEdge: 720, codec: "vp9" },
  { file: "1080.webm", mime: "video/webm", shortEdge: 1080, codec: "vp9" },
];

/** Which renditions to produce. WebM can be switched off (VIDEO_WEBM=off) if the server is too slow. */
export function selectRenditions(env: { VIDEO_WEBM?: string }): RenditionSpec[] {
  const webm = (env.VIDEO_WEBM ?? "on").trim().toLowerCase() !== "off";
  return RENDITIONS.filter((spec) => webm || spec.codec !== "vp9");
}

/** Threads per encode: the VPS has 2 vCPU and the admin server must stay responsive. */
export const FFMPEG_THREADS = 2;

/** Output dimensions for a source of `width` x `height` (already rotation-corrected): the short
 * edge capped at `shortEdge`, the other edge kept in proportion, both even (yuv420p needs it). */
export function outputDimensions(width: number, height: number, shortEdge: number): { width: number; height: number } {
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const short = Math.min(width, height);
  const scale = Math.min(1, shortEdge / short);
  return { width: even(width * scale), height: even(height * scale) };
}

/** ffmpeg demuxer for an accepted upload extension. Forcing it (instead of letting ffmpeg sniff
 * untrusted bytes) keeps playlist/concat-style inputs that reference other files or URLs from ever
 * being opened; `mov` also reads MP4. */
export type InputFormat = "mov" | "matroska";
export function inputFormatForKey(sourceKey: string): InputFormat {
  return /\.webm$/i.test(sourceKey) ? "matroska" : "mov";
}

/** Read the local temp file only: no network or other protocols, whatever the file claims. */
function inputArgs(input: string, format: InputFormat): string[] {
  return ["-protocol_whitelist", "file", "-f", format, "-i", input];
}

export function ffprobeArgs(input: string, format: InputFormat = "mov"): string[] {
  return ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-protocol_whitelist", "file", "-f", format, input];
}

export function transcodeArgs(spec: RenditionSpec, input: string, output: string, source: { width: number; height: number }, format: InputFormat = "mov"): string[] {
  const { width, height } = outputDimensions(source.width, source.height, spec.shortEdge);
  const common = [
    "-hide_banner",
    "-nostdin",
    "-y",
    ...inputArgs(input, format),
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-dn",
    "-map_metadata",
    "-1",
    "-vf",
    `scale=${width}:${height}:flags=lanczos,format=yuv420p`,
    "-threads",
    String(FFMPEG_THREADS),
  ];
  if (spec.codec === "h264") {
    const is720 = spec.shortEdge === 720;
    return [
      ...common,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-profile:v",
      is720 ? "main" : "high",
      "-crf",
      is720 ? "26" : "24",
      "-maxrate",
      is720 ? "1600k" : "3500k",
      "-bufsize",
      is720 ? "3200k" : "7000k",
      "-movflags",
      "+faststart",
      "-f",
      "mp4",
      output,
    ];
  }
  return [
    ...common,
    "-c:v",
    "libvpx-vp9",
    "-b:v",
    "0",
    "-crf",
    spec.shortEdge === 720 ? "36" : "34",
    "-deadline",
    "good",
    "-cpu-used",
    "5",
    "-row-mt",
    "1",
    "-f",
    "webm",
    output,
  ];
}

/** Second (fractional) the auto poster is taken at: 1 s in, or a third of a short clip. */
export function posterTimeSeconds(durationMs: number): number {
  return Math.round(Math.min(1, durationMs / 3000) * 1000) / 1000;
}

export function posterFrameArgs(input: string, output: string, durationMs: number, format: InputFormat = "mov"): string[] {
  return ["-hide_banner", "-nostdin", "-y", "-ss", String(posterTimeSeconds(durationMs)), ...inputArgs(input, format), "-frames:v", "1", "-an", "-map_metadata", "-1", "-f", "image2", "-c:v", "png", output];
}
