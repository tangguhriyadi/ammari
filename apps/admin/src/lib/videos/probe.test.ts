import { describe, expect, test } from "vitest";
import { parseProbe, VideoProbeError } from "./probe";

function probe(format: Record<string, unknown>, streams: Record<string, unknown>[]): string {
  return JSON.stringify({ format, streams });
}

describe("parseProbe", () => {
  test("reads duration and size of the first real video stream", () => {
    const json = probe({ format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.345" }, [
      { codec_type: "audio" },
      { codec_type: "video", width: 1920, height: 1080 },
    ]);
    expect(parseProbe(json)).toEqual({ durationMs: 12_345, width: 1920, height: 1080, formatName: "mov,mp4,m4a,3gp,3g2,mj2" });
  });

  test("a portrait phone clip stored rotated reports display dimensions", () => {
    const tagged = probe({ format_name: "mov,mp4", duration: "5" }, [{ codec_type: "video", width: 1920, height: 1080, tags: { rotate: "90" } }]);
    expect(parseProbe(tagged)).toMatchObject({ width: 1080, height: 1920 });
    const sideData = probe({ format_name: "mov,mp4", duration: "5" }, [{ codec_type: "video", width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }]);
    expect(parseProbe(sideData)).toMatchObject({ width: 1080, height: 1920 });
  });

  test("refuses non-video files with a reason the admin can read", () => {
    const cases: [string, string][] = [
      ["not json", "File bukan video yang bisa dibaca."],
      [probe({ format_name: "png_pipe", duration: "1" }, [{ codec_type: "video", width: 1, height: 1 }]), "Format video harus MP4, MOV, atau WebM."],
      [probe({ format_name: "mp3", duration: "1" }, [{ codec_type: "audio" }]), "Format video harus MP4, MOV, atau WebM."],
      [probe({ format_name: "mov,mp4", duration: "1" }, [{ codec_type: "audio" }]), "File tidak berisi gambar video."],
      [probe({ format_name: "mov,mp4", duration: "1" }, [{ codec_type: "video", width: 1, height: 1, disposition: { attached_pic: 1 } }]), "File tidak berisi gambar video."],
      [probe({ format_name: "matroska,webm" }, [{ codec_type: "video", width: 10, height: 10 }]), "Durasi video tidak terbaca."],
    ];
    for (const [json, reason] of cases) {
      expect(() => parseProbe(json)).toThrow(VideoProbeError);
      expect(() => parseProbe(json)).toThrow(reason);
    }
  });
});

describe("WebM without a container duration", () => {
  test("falls back to the stream's DURATION tag", () => {
    const json = probe({ format_name: "matroska,webm", duration: "N/A" }, [{ codec_type: "video", width: 720, height: 1280, tags: { DURATION: "00:00:12.345000000" } }]);
    expect(parseProbe(json).durationMs).toBe(12_345);
  });
});
