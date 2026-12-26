import { afterEach, describe, expect, test, vi } from "vitest";
import { POST } from "./route";

// Same reasoning as apps/admin's api/test/login/route.test.ts — no env manipulation here at
// all. apps/web's vitest suite never sets E2E_TEST_LOGIN, the same condition that must hold in
// any real deployment, so this proves the real route handler (not just the pure gate function
// in e2e-gate.test.ts) returns 404 in that state.
describe("POST /api/test/preview-token — e2e flag absent (the deployed/production condition)", () => {
  test("responds 404 for a request that looks like a legitimate localhost e2e call", async () => {
    const request = new Request("http://localhost:3100/api/test/preview-token", {
      method: "POST",
      headers: { host: "localhost:3100", "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const response = await POST(request as never);
    expect(response.status).toBe(404);
  });

  test("responds 404 even with no body", async () => {
    const request = new Request("http://localhost:3100/api/test/preview-token", { method: "POST" });
    const response = await POST(request as never);
    expect(response.status).toBe(404);
  });

  test("404 for a blog-post token request (blogPostId) as well, not 403", async () => {
    const request = new Request("http://localhost:3100/api/test/preview-token", {
      method: "POST",
      headers: { host: "localhost:3100", "content-type": "application/json" },
      body: JSON.stringify({ blogPostId: "11111111-1111-1111-1111-111111111111" }),
    });
    const response = await POST(request as never);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });

  test("404 when the flag is set but NODE_ENV is production", async () => {
    vi.stubEnv("E2E_TEST_LOGIN", "true");
    vi.stubEnv("NODE_ENV", "production");
    const request = new Request("http://localhost:3100/api/test/preview-token", { method: "POST", headers: { host: "localhost:3100" }, body: "{}" });
    expect((await POST(request as never)).status).toBe(404);
  });
});

afterEach(() => vi.unstubAllEnvs());
