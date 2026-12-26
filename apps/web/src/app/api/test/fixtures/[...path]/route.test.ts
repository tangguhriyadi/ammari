import { afterEach, describe, expect, test, vi } from "vitest";
import { GET } from "./route";

// Same reasoning as ../../preview-token/route.test.ts: the real route handler, not just the pure gate
// in lib/fixtures/e2e-fixtures-gate.test.ts. apps/web's vitest suite never sets E2E_TEST_LOGIN, the
// condition that must hold on every server (deploy/set-env-var.sh refuses to write it).
const PHOTO = ["content", "blog", "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222", "800.webp"];

function call(path: string[], host = "localhost:3100") {
  const request = new Request(`http://${host}/api/test/fixtures/${path.join("/")}`, { headers: { host } });
  return GET(request as never, { params: Promise.resolve({ path }) });
}

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/test/fixtures/* — gate closed", () => {
  test("404 (not 403) for a request that looks like a legitimate localhost e2e call, flag absent", async () => {
    const response = await call(["general", "800.webp"]);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });

  test("404 for a blog photo path too", async () => {
    expect((await call(PHOTO)).status).toBe(404);
  });

  test("404 when the flag is set but NODE_ENV is production", async () => {
    vi.stubEnv("E2E_TEST_LOGIN", "true");
    vi.stubEnv("NODE_ENV", "production");
    expect((await call(["general", "800.webp"])).status).toBe(404);
  });

  test("404 when the flag is set but the host is not loopback", async () => {
    vi.stubEnv("E2E_TEST_LOGIN", "true");
    expect((await call(["general", "800.webp"], "ammari.my.id")).status).toBe(404);
  });
});
