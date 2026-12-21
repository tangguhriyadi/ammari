// Parses `ffprobe -print_format json -show_format -show_streams` output into what the job needs.
// Pure: the input is untrusted (it describes an uploaded file), so every field is read defensively.

export interface ProbedVideo {
  durationMs: number;
  /** Display dimensions, rotation applied (a portrait phone clip stored rotated reports 1080x1920). */
  width: number;
  height: number;
  formatName: string;
}

export class VideoProbeError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "VideoProbeError";
  }
}

/** Containers we accept (ffprobe's format_name lists aliases joined by commas). */
const ACCEPTED_FORMATS = ["mov", "mp4", "m4a", "3gp", "3g2", "mj2", "matroska", "webm"];

function num(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function rotationOf(stream: Record<string, unknown>): number {
  const tags = (stream.tags ?? {}) as Record<string, unknown>;
  const fromTag = num(tags.rotate);
  if (fromTag !== null) return fromTag;
  const sideData = Array.isArray(stream.side_data_list) ? stream.side_data_list : [];
  for (const entry of sideData) {
    const rotation = num((entry as Record<string, unknown>)?.rotation);
    if (rotation !== null) return rotation;
  }
  return 0;
}

/** Matroska/WebM from browsers and some apps carry the length only as a stream tag
 * ("DURATION": "00:00:12.345000000"). */
function tagDurationSeconds(stream: Record<string, unknown>): number | null {
  const tags = (stream.tags ?? {}) as Record<string, unknown>;
  const raw = tags.DURATION ?? tags.duration;
  if (typeof raw !== "string") return null;
  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(raw.trim());
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function parseProbe(json: string): ProbedVideo {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new VideoProbeError("File bukan video yang bisa dibaca.");
  }
  const format = (data.format ?? {}) as Record<string, unknown>;
  const formatName = typeof format.format_name === "string" ? format.format_name : "";
  if (!formatName.split(",").some((name) => ACCEPTED_FORMATS.includes(name.trim()))) {
    throw new VideoProbeError("Format video harus MP4, MOV, atau WebM.");
  }
  const streams = Array.isArray(data.streams) ? (data.streams as Record<string, unknown>[]) : [];
  const video = streams.find((stream) => stream?.codec_type === "video" && (stream.disposition as Record<string, unknown> | undefined)?.attached_pic !== 1);
  if (!video) throw new VideoProbeError("File tidak berisi gambar video.");
  const rawWidth = num(video.width);
  const rawHeight = num(video.height);
  if (!rawWidth || !rawHeight || rawWidth <= 0 || rawHeight <= 0) throw new VideoProbeError("Ukuran video tidak terbaca.");
  const seconds = num(format.duration) ?? num(video.duration) ?? tagDurationSeconds(video);
  if (seconds === null || seconds <= 0) throw new VideoProbeError("Durasi video tidak terbaca.");
  const quarterTurn = Math.abs(Math.round(rotationOf(video) / 90)) % 2 === 1;
  return {
    durationMs: Math.round(seconds * 1000),
    width: quarterTurn ? rawHeight : rawWidth,
    height: quarterTurn ? rawWidth : rawHeight,
    formatName,
  };
}
