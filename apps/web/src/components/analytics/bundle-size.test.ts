import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

// docs/plans/visitor-analytics.md §3.1: the beacon ships in every page, under 2 KB gzipped. Measured
// on the transpiled, comments-stripped but NOT minified sources, so the real minified bundle is
// smaller; and the client files may import nothing heavy (no db schema, no zod).
const FILES = ["../../lib/analytics/track.ts", "./beacon.tsx", "./track-on-mount.tsx"];

function source(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
}

test("the client beacon is under 2 KB gzipped", () => {
  const js = FILES.map((file) =>
    ts.transpileModule(source(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, removeComments: true } }).outputText,
  ).join("\n");
  expect(gzipSync(js).length).toBeLessThan(2048);
});

test("the client files import only react, next/navigation and each other", () => {
  for (const file of FILES) {
    const imports = [...source(file).matchAll(/^import (?:type )?[^;]*? from "([^"]+)"/gm)].map((match) => match[1]!);
    for (const spec of imports) expect(["react", "next/navigation", "@/lib/analytics/track", "./payload"]).toContain(spec);
  }
});
