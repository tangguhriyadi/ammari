// Video transcode benchmark (docs/plans/hero-carousel-and-product-video.md §8). Runs the EXACT
// ffprobe/ffmpeg arguments the job uses (src/lib/videos/ffmpeg-args.ts) on a local sample and prints
// each output's size and wall time. Writes only into a fresh temp directory; touches no database or
// storage. Run it where the numbers matter (the VPS, or inside the built admin image):
//
//   pnpm --filter @ammari/admin exec tsx scripts/video-bench.ts /path/to/sample.mp4
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ffprobeArgs, inputFormatForKey, posterFrameArgs, selectRenditions, transcodeArgs } from "../src/lib/videos/ffmpeg-args";
import { parseProbe } from "../src/lib/videos/probe";

const input = process.argv[2];
if (!input) {
  console.error("usage: tsx scripts/video-bench.ts <sample video>");
  process.exit(2);
}

function run(command: string, args: string[]): { ms: number; stdout: string } {
  const started = Date.now();
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) {
    console.error(`${command} failed:\n${(result.stderr ?? "").split("\n").slice(-5).join("\n")}`);
    process.exit(1);
  }
  return { ms: Date.now() - started, stdout: result.stdout };
}

const format = inputFormatForKey(input);
const probe = parseProbe(run("ffprobe", ffprobeArgs(input, format)).stdout);
console.log(`source: ${path.basename(input)}  ${probe.width}x${probe.height}  ${(probe.durationMs / 1000).toFixed(1)} s  ${(statSync(input).size / 1e6).toFixed(1)} MB`);

const dir = mkdtempSync(path.join(tmpdir(), "video-bench-"));
try {
  let total = 0;
  for (const spec of selectRenditions({ VIDEO_WEBM: process.env.VIDEO_WEBM })) {
    const output = path.join(dir, spec.file);
    const { ms } = run("ffmpeg", transcodeArgs(spec, input, output, probe, format));
    total += ms;
    const bytes = statSync(output).size;
    const per10s = (bytes / (probe.durationMs / 10_000) / 1e6).toFixed(2);
    console.log(`${spec.file.padEnd(10)} ${(bytes / 1e6).toFixed(2).padStart(7)} MB  (${per10s} MB per 10 s)  ${(ms / 1000).toFixed(1).padStart(6)} s`);
  }
  const { ms } = run("ffmpeg", posterFrameArgs(input, path.join(dir, "poster.png"), probe.durationMs, format));
  total += ms;
  console.log(`poster     ${(ms / 1000).toFixed(1)} s`);
  console.log(`total      ${(total / 1000).toFixed(1)} s for ${(probe.durationMs / 1000).toFixed(1)} s of video`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
