import { afterEach, describe, expect, it, vi } from "vitest";

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" },
});

describe("API client authentication", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("adds the access token obtained during login", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "first-token", token_type: "Bearer", expires_in: 900 }))
      .mockImplementationOnce(async (input: Request) => {
        expect(input.headers.get("Authorization")).toBe("Bearer first-token");
        return jsonResponse({ id: 1, email: "user@example.com", created_at: "2026-09-09T00:00:00Z", updated_at: "2026-09-09T00:00:00Z" });
      });
    vi.stubGlobal("fetch", fetchMock);
    const { authenticate } = await import("./client");
    const account = await authenticate("login", { email: "user@example.com", password: "password1" });
    expect(account.email).toBe("user@example.com");
  });

  it("rotates the refresh cookie once and retries a rejected request", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "first-token", token_type: "Bearer", expires_in: 900 }))
      .mockResolvedValueOnce(jsonResponse({ id: 1, email: "user@example.com", created_at: "2026-09-09T00:00:00Z", updated_at: "2026-09-09T00:00:00Z" }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: "UNAUTHORIZED", message: "Expired" } }, 401))
      .mockResolvedValueOnce(jsonResponse({ access_token: "second-token", token_type: "Bearer", expires_in: 900 }))
      .mockImplementationOnce(async (input: Request) => {
        expect(input.headers.get("Authorization")).toBe("Bearer second-token");
        return jsonResponse([]);
      });
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    const { authenticate, listCategories } = await import("./client");
    await authenticate("login", { email: "user@example.com", password: "password1" });
    await expect(listCategories("expense")).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
