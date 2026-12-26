import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { generateBlogPreviewToken, generateHomepagePreviewToken } from "./preview-token";

describe("generateHomepagePreviewToken", () => {
  let savedSecret: string | undefined;

  beforeEach(() => {
    savedSecret = process.env.PREVIEW_SECRET;
    process.env.PREVIEW_SECRET = "test-preview-secret";
  });

  afterEach(() => {
    if (savedSecret === undefined) delete process.env.PREVIEW_SECRET;
    else process.env.PREVIEW_SECRET = savedSecret;
  });

  test("is well-formed: <digits>.<hex>", () => {
    expect(generateHomepagePreviewToken()).toMatch(/^\d+\.[0-9a-f]+$/);
  });

  test("the expiry encodes roughly 15 minutes from `now`", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const token = generateHomepagePreviewToken(now);
    const [expiresAt] = token.split(".");
    expect(Number(expiresAt)).toBe(Math.floor(now.getTime() / 1000) + 15 * 60);
  });

  test("the same input (secret, now) always produces the same token — deterministic HMAC", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(generateHomepagePreviewToken(now)).toBe(generateHomepagePreviewToken(now));
  });

  test("a different secret produces a different signature for the same expiry", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const tokenA = generateHomepagePreviewToken(now);
    process.env.PREVIEW_SECRET = "a-different-secret";
    const tokenB = generateHomepagePreviewToken(now);
    expect(tokenA).not.toBe(tokenB);
    expect(tokenA.split(".")[0]).toBe(tokenB.split(".")[0]); // same expiry, different mac
  });

  test("throws when PREVIEW_SECRET is unset", () => {
    delete process.env.PREVIEW_SECRET;
    expect(() => generateHomepagePreviewToken()).toThrow(/PREVIEW_SECRET is not set/);
  });
});

describe("generateBlogPreviewToken", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const POST_A = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
  const POST_B = "5d2c8e4a-7b6f-4e1a-8c3d-9f0a1b2c3d4e";
  let savedSecret: string | undefined;

  beforeEach(() => {
    savedSecret = process.env.PREVIEW_SECRET;
    process.env.PREVIEW_SECRET = "test-preview-secret";
  });
  afterEach(() => {
    if (savedSecret === undefined) delete process.env.PREVIEW_SECRET;
    else process.env.PREVIEW_SECRET = savedSecret;
  });

  test("same shape and 15-minute expiry as the homepage token, but a signature bound to the post id", () => {
    const token = generateBlogPreviewToken(POST_A, now);
    expect(token).toMatch(/^\d+\.[0-9a-f]{64}$/);
    expect(Number(token.split(".")[0])).toBe(Math.floor(now.getTime() / 1000) + 15 * 60);
    expect(token).not.toBe(generateBlogPreviewToken(POST_B, now));
    expect(token).not.toBe(generateHomepagePreviewToken(now));
  });
});
