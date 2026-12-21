import { describe, expect, test } from "vitest";
import { ffprobeArgs, inputFormatForKey, outputDimensions, posterFrameArgs, posterTimeSeconds, RENDITIONS, selectRenditions, transcodeArgs } from "./ffmpeg-args";

describe("outputDimensions", () => {
  test("caps the short edge, keeps the ratio, never upscales, always even", () => {
    expect(outputDimensions(1080, 1920, 720)).toEqual({ width: 720, height: 1280 });
    expect(outputDimensions(3840, 2160, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(outputDimensions(640, 360, 720)).toEqual({ width: 640, height: 360 });
    expect(outputDimensions(1081, 1921, 1080)).toEqual({ width: 1080, height: 1920 });
    expect(outputDimensions(721, 1279, 720)).toEqual({ width: 720, height: 1278 });
  });
});

describe("transcodeArgs", () => {
  const source = { width: 1080, height: 1920 };
  const [mp4720, mp41080, webm720] = RENDITIONS;

  test("every output drops audio, subtitles, data and metadata, and is capped to 2 threads", () => {
    for (const spec of RENDITIONS) {
      const args = transcodeArgs(spec, "in", "out", source);
      expect(args).toEqual(expect.arrayContaining(["-an", "-sn", "-dn"]));
      expect(args.join(" ")).toContain("-map 0:v:0");
      expect(args.join(" ")).toContain("-map_metadata -1");
      expect(args.join(" ")).toContain("-threads 2");
      expect(args.at(-1)).toBe("out");
    }
  });

  test("H.264 MP4 with faststart, capped bitrate; VP9 WebM in constant-quality mode", () => {
    const h264 = transcodeArgs(mp4720!, "in", "out.mp4", source).join(" ");
    expect(h264).toContain("-c:v libx264");
    expect(h264).toContain("-movflags +faststart");
    expect(h264).toContain("-maxrate 1600k");
    expect(h264).toContain("scale=720:1280");
    expect(transcodeArgs(mp41080!, "in", "out.mp4", source).join(" ")).toContain("scale=1080:1920");
    const vp9 = transcodeArgs(webm720!, "in", "out.webm", source).join(" ");
    expect(vp9).toContain("-c:v libvpx-vp9 -b:v 0 -crf 36");
    expect(vp9).toContain("-row-mt 1");
  });

  test("VIDEO_WEBM=off keeps the MP4 renditions only", () => {
    expect(selectRenditions({}).map((spec) => spec.file)).toEqual(["720.mp4", "1080.mp4", "720.webm", "1080.webm"]);
    expect(selectRenditions({ VIDEO_WEBM: "OFF" }).map((spec) => spec.file)).toEqual(["720.mp4", "1080.mp4"]);
  });
});

describe("poster frame", () => {
  test("1 s in, or a third of a short clip", () => {
    expect(posterTimeSeconds(10_000)).toBe(1);
    expect(posterTimeSeconds(1_500)).toBe(0.5);
    expect(posterFrameArgs("in", "out.png", 10_000)).toEqual(expect.arrayContaining(["-ss", "1", "-frames:v", "1"]));
  });
});

describe("untrusted input", () => {
  test("every command reads only the local file, with the demuxer forced from the validated extension", () => {
    expect(inputFormatForKey("p/video-sources/a/source.webm")).toBe("matroska");
    expect(inputFormatForKey("p/video-sources/a/source.mov")).toBe("mov");
    expect(inputFormatForKey("p/video-sources/a/source.mp4")).toBe("mov");
    const commands = [ffprobeArgs("in", "matroska"), transcodeArgs(RENDITIONS[0]!, "in", "out", { width: 720, height: 1280 }, "matroska"), posterFrameArgs("in", "out", 5000, "matroska")];
    for (const args of commands) {
      expect(args.join(" ")).toContain("-protocol_whitelist file -f matroska");
      expect(args.indexOf("-f")).toBeLessThan(args.indexOf("in"));
    }
  });
});
