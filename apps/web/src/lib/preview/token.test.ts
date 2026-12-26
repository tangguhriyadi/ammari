import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createHmac } from "node:crypto";
import { generateBlogPreviewToken, generateHomepagePreviewToken, verifyBlogPreviewToken, verifyHomepagePreviewToken } from "./token";

describe("generateHomepagePreviewToken / verifyHomepagePreviewToken", () => {
  let savedSecret: string | undefined;

  beforeEach(() => {
    savedSecret = process.env.PREVIEW_SECRET;
    process.env.PREVIEW_SECRET = "test-preview-secret";
  });

  afterEach(() => {
    if (savedSecret === undefined) delete process.env.PREVIEW_SECRET;
    else process.env.PREVIEW_SECRET = savedSecret;
  });

  test("a freshly minted token verifies", () => {
    const token = generateHomepagePreviewToken();
    expect(verifyHomepagePreviewToken(token)).toBe(true);
  });

  test("is well-formed: <digits>.<hex>", () => {
    const token = generateHomepagePreviewToken();
    expect(token).toMatch(/^\d+\.[0-9a-f]+$/);
  });

  test("an expired token is rejected", () => {
    const token = generateHomepagePreviewToken({ ttlSeconds: -10 });
    expect(verifyHomepagePreviewToken(token)).toBe(false);
  });

  test("a token right at the expiry boundary (now === expiresAt) still verifies", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const token = generateHomepagePreviewToken({ ttlSeconds: 60, now });
    expect(verifyHomepagePreviewToken(token, new Date(now.getTime() + 60_000))).toBe(true);
    expect(verifyHomepagePreviewToken(token, new Date(now.getTime() + 61_000))).toBe(false);
  });

  test("a tampered signature is rejected", () => {
    const token = generateHomepagePreviewToken();
    const [expiresAt, mac] = token.split(".");
    const flippedLastChar = mac!.slice(0, -1) + (mac!.at(-1) === "0" ? "1" : "0");
    expect(verifyHomepagePreviewToken(`${expiresAt}.${flippedLastChar}`)).toBe(false);
  });

  test("a tampered expiry (pushed into the future) is rejected — the signature no longer matches", () => {
    const token = generateHomepagePreviewToken({ ttlSeconds: -10 }); // already-expired token
    const [expiresAt, mac] = token.split(".");
    const pushedOut = Number(expiresAt) + 10_000;
    expect(verifyHomepagePreviewToken(`${pushedOut}.${mac}`)).toBe(false);
  });

  test("a token signed with a different secret is rejected", () => {
    const token = generateHomepagePreviewToken();
    process.env.PREVIEW_SECRET = "a-completely-different-secret";
    expect(verifyHomepagePreviewToken(token)).toBe(false);
  });

  test("malformed tokens are rejected without throwing", () => {
    expect(verifyHomepagePreviewToken("")).toBe(false);
    expect(verifyHomepagePreviewToken("not-a-token")).toBe(false);
    expect(verifyHomepagePreviewToken("123")).toBe(false);
    expect(verifyHomepagePreviewToken("123.456.789")).toBe(false);
    expect(verifyHomepagePreviewToken("abc.def")).toBe(false);
    expect(verifyHomepagePreviewToken("123.not-hex")).toBe(false);
    expect(verifyHomepagePreviewToken("123.")).toBe(false);
    expect(verifyHomepagePreviewToken(".abc")).toBe(false);
  });

  test("a mac of the wrong length (but valid hex) is rejected, not thrown", () => {
    const token = generateHomepagePreviewToken();
    const [expiresAt] = token.split(".");
    expect(verifyHomepagePreviewToken(`${expiresAt}.ab`)).toBe(false);
  });
});

describe("blog preview tokens", () => {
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

  test("verifies for its own post only", () => {
    const token = generateBlogPreviewToken(POST_A);
    expect(verifyBlogPreviewToken(token, POST_A)).toBe(true);
    expect(verifyBlogPreviewToken(token, POST_B)).toBe(false);
  });

  test("is not interchangeable with the homepage token, either way", () => {
    expect(verifyBlogPreviewToken(generateHomepagePreviewToken(), POST_A)).toBe(false);
    expect(verifyHomepagePreviewToken(generateBlogPreviewToken(POST_A))).toBe(false);
  });

  test("accepts exactly what apps/admin signs: HMAC-SHA256 over blog-draft:<id>:<expiry>", () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 600;
    const mac = createHmac("sha256", "test-preview-secret").update(`blog-draft:${POST_A}:${expiresAt}`).digest("hex");
    expect(verifyBlogPreviewToken(`${expiresAt}.${mac}`, POST_A)).toBe(true);
  });

  test("an expired, tampered or malformed token is rejected", () => {
    expect(verifyBlogPreviewToken(generateBlogPreviewToken(POST_A, { ttlSeconds: -10 }), POST_A)).toBe(false);
    const [expiresAt, mac] = generateBlogPreviewToken(POST_A).split(".");
    expect(verifyBlogPreviewToken(`${Number(expiresAt) + 1}.${mac}`, POST_A)).toBe(false);
    for (const bad of ["", "abc", "123.zz", "1.2.3"]) expect(verifyBlogPreviewToken(bad, POST_A)).toBe(false);
  });
});
