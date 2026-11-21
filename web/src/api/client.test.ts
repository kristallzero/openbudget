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
        return jsonResponse({ items: [], order_revision: "1" });
      });
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    const { authenticate, listCategories } = await import("./client");
    await authenticate("login", { email: "user@example.com", password: "password1" });
    await expect(listCategories("expense")).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

describe("category response compatibility", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([{ body: [] }, { body: { items: {}, order_revision: "1" } }])("rejects incompatible category responses before rendering: %j", async ({ body }) => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));
    const { getCategoryTree, listCategories } = await import("./client");
    await expect(getCategoryTree("expense")).rejects.toMatchObject({ code: "INCOMPATIBLE_CATEGORY_RESPONSE" });
    await expect(listCategories("income")).rejects.toMatchObject({ code: "INCOMPATIBLE_CATEGORY_RESPONSE" });
  });
});

describe("server selection and account concurrency", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("uses the applied server and keeps credentials out of server selection", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ access_token: "token" })).mockResolvedValueOnce(jsonResponse({ id: 1, email: "user@example.com" }));
    vi.stubGlobal("fetch", fetchMock);
    const { setServerAddress, authenticate } = await import("./client");
    setServerAddress("https://budget.example/");
    expect(fetchMock).not.toHaveBeenCalled();
    await authenticate("login", { email: "user@example.com", password: "password1" });
    expect((fetchMock.mock.calls[0][0] as Request).url).toBe("https://budget.example/api/v1/auth/login");
  });
  it("discards the access token and skips refresh after the server revokes the session", async () => {
    const account = { id: 1, email: "user@example.com" };
    const replaced = { ...account, email: "next@example.com" };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token" }))
      .mockResolvedValueOnce(new Response(JSON.stringify(account), { headers: { "Content-Type": "application/json", ETag: '"v1"' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(replaced), {
        headers: { "Content-Type": "application/json", ETag: '"v2"', "X-Session-Revoked": "true" },
      }))
      .mockImplementationOnce(async (request: Request) => {
        expect(request.headers.has("Authorization")).toBe(false);
        expect(request.headers.has("If-None-Match")).toBe(false);
        return jsonResponse({ error: { code: "UNAUTHORIZED", message: "Revoked" } }, 401);
      });
    vi.stubGlobal("fetch", fetchMock);
    const { authenticate, getAccount, saveAccountSettings } = await import("./client");
    const base = await authenticate("login", { email: account.email, password: "oldpassword1" });
    const onRevoked = vi.fn();
    window.addEventListener("openbudget:session-revoked", onRevoked, { once: true });
    await expect(saveAccountSettings({ email: replaced.email, current_password: "oldpassword1" }, base))
      .resolves.toEqual({ account: replaced, sessionRevoked: true });
    expect(onRevoked).toHaveBeenCalledOnce();
    await expect(getAccount()).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("sends the account ETag and retains the idempotency key on an identical retry", async () => {
    const account = { id: 1, email: "user@example.com" };
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(account), { headers: { "Content-Type": "application/json", ETag: '"v1"' } }))
      .mockRejectedValueOnce(new TypeError("network failed"))
      .mockResolvedValueOnce(new Response(JSON.stringify(account), { headers: { "Content-Type": "application/json", ETag: '"v2"' } }));
    vi.stubGlobal("fetch", fetchMock);
    const { getAccount, updateAccount } = await import("./client");
    const base = await getAccount();
    await expect(updateAccount({ email: "user@example.com" }, base)).rejects.toThrow();
    await updateAccount({ email: "user@example.com" }, base);
    const first = fetchMock.mock.calls[1][0] as Request;
    const retry = fetchMock.mock.calls[2][0] as Request;
    expect(first.headers.get("If-Match")).toBe('"v1"');
    expect(first.headers.get("Idempotency-Key")).toBeTruthy();
    expect(retry.headers.get("Idempotency-Key")).toBe(first.headers.get("Idempotency-Key"));
  });
});

describe("server changes during requests", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("rejects a successful account response from the old server", async () => {
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const { getAccount, setServerAddress } = await import("./client");
    const request = getAccount();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    setServerAddress("https://new.example");
    finish(jsonResponse({ id: 1, email: "old@example.com" }));
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });
  it("does not dispatch unauthorized when an old-server refresh finishes after switching", async () => {
    let finishRefresh!: (response: Response) => void;
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: { code: "UNAUTHORIZED", message: "Expired" } }, 401)).mockImplementationOnce(() => new Promise<Response>((resolve) => { finishRefresh = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const { getAccount, setServerAddress } = await import("./client");
    const signedOut = vi.fn();
    window.addEventListener("openbudget:unauthorized", signedOut);
    const request = getAccount();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    setServerAddress("https://new.example");
    finishRefresh(jsonResponse({ access_token: "old-token" }));
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(signedOut).not.toHaveBeenCalled();
    window.removeEventListener("openbudget:unauthorized", signedOut);
  });
});

describe("conditional account reads", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });

  function accountResponse(id: number, email: string, tag: string): Response {
    return new Response(JSON.stringify({ id, email, preferences: {} }), {
      headers: { "Content-Type": "application/json", ETag: tag },
    });
  }

  it("reuses an unchanged account, then uses the updated ETag after a new response and after a save", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(accountResponse(1, "old@example.com", '"v1"'))
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"v1"' } }))
      .mockResolvedValueOnce(accountResponse(1, "updated@example.com", '"v2"'))
      .mockResolvedValueOnce(accountResponse(1, "saved@example.com", '"v3"'))
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"v3"' } }));
    vi.stubGlobal("fetch", fetchMock);
    const { getAccount, updateAccount } = await import("./client");

    const initial = await getAccount();
    await expect(getAccount()).resolves.toBe(initial);
    const updated = await getAccount();
    expect(updated.email).toBe("updated@example.com");
    const saved = await updateAccount({ email: "saved@example.com" }, updated);
    await expect(getAccount()).resolves.toBe(saved);

    const requests = fetchMock.mock.calls.map(([request]) => request as Request);
    expect(requests.map((request) => request.headers.get("If-None-Match"))).toEqual([null, '"v1"', '"v1"', null, '"v3"']);
    expect(requests[3].headers.get("If-Match")).toBe('"v2"');
  });

  it("drops the old account snapshot when logging out and signing in to another account", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "first-token" }))
      .mockResolvedValueOnce(accountResponse(1, "first@example.com", '"account-1-1"'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ access_token: "second-token" }))
      .mockResolvedValueOnce(accountResponse(2, "second@example.com", '"account-2-1"'));
    vi.stubGlobal("fetch", fetchMock);
    const { authenticate, logout } = await import("./client");

    await authenticate("login", { email: "first@example.com", password: "password1" });
    await logout();
    const second = await authenticate("login", { email: "second@example.com", password: "password1" });

    expect(second.id).toBe(2);
    expect((fetchMock.mock.calls[4][0] as Request).headers.get("If-None-Match")).toBeNull();
  });

  it("rejects a late 304 from the previous server and makes a fresh request to the new server", async () => {
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(accountResponse(1, "old@example.com", '"v1"'))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(accountResponse(1, "new@example.com", '"v1"'));
    vi.stubGlobal("fetch", fetchMock);
    const { getAccount, setServerAddress } = await import("./client");

    await getAccount();
    const pending = getAccount();
    const rejection = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    setServerAddress("https://new.example");
    finish(new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
    await rejection;

    await expect(getAccount()).resolves.toMatchObject({ email: "new@example.com" });
    expect((fetchMock.mock.calls[2][0] as Request).headers.get("If-None-Match")).toBeNull();
  });
});

describe("registration preferences", () => {
  it("keeps an existing account profile on login despite local selections", async () => {
    localStorage.setItem("openbudget.auth.language", "ru");
    localStorage.setItem("openbudget.theme", "dark");
    localStorage.setItem("openbudget.date_format", "MM/DD/YYYY");
    const preferences = { theme: "light", language: "en", date_format: "YYYY-MM-DD", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" };
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ access_token: "token" })).mockResolvedValueOnce(new Response(JSON.stringify({ id: 1, email: "test@example.com", preferences }), { headers: { "Content-Type": "application/json", ETag: '"v1"' } }));
    vi.stubGlobal("fetch", fetchMock);
    const { authenticate } = await import("./client");
    expect((await authenticate("login", { email: "test@example.com", password: "password1" })).preferences).toEqual(preferences);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("applies an explicitly selected Russian language to a new account", async () => {
    localStorage.setItem("openbudget.auth.language", "ru");
    localStorage.setItem("openbudget.theme", "dark");
    localStorage.setItem("openbudget.date_format", "MM/DD/YYYY");
    const preferences = { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" };
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ access_token: "token" }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 1, email: "test@example.com", preferences }), { headers: { "Content-Type": "application/json", ETag: '"v1"' } }))
      .mockImplementationOnce(async (request: Request) => {
        expect(request.headers.get("If-Match")).toBe('"v1"');
        expect(await request.json()).toEqual({ preferences: { language: "ru", theme: "dark", date_format: "MM/DD/YYYY" } });
        return new Response(JSON.stringify({ id: 1, email: "test@example.com", preferences: { ...preferences, language: "ru" } }), { headers: { "Content-Type": "application/json", ETag: '"v2"' } });
      });
    vi.stubGlobal("fetch", fetchMock);
    const { authenticate } = await import("./client");
    expect((await authenticate("register", { email: "test@example.com", password: "password1" })).preferences.language).toBe("ru");
  });
});

describe("session transition races", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("waits for an in-flight refresh before revoking the rotated cookie and never retries the old request", async () => {
    let finishRefresh!: (response: Response) => void;
    const calls: string[] = [];
    const fetchMock = vi.fn((input: Request | string) => {
      const url = typeof input === "string" ? input : input.url;
      calls.push(url);
      if (url.endsWith("/account")) return Promise.resolve(jsonResponse({ error: { code: "UNAUTHORIZED", message: "expired" } }, 401));
      if (url.endsWith("/refresh")) return new Promise<Response>((resolve) => { finishRefresh = resolve; });
      if (url.endsWith("/logout")) return Promise.resolve(new Response(null, { status: 204 }));
      throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { getAccount, logout } = await import("./client");
    const oldRequest = getAccount();
    const oldRejection = expect(oldRequest).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(calls.some((url) => url.endsWith("/refresh"))).toBe(true));
    const signingOut = logout();
    expect(calls.some((url) => url.endsWith("/logout"))).toBe(false);
    finishRefresh(jsonResponse({ access_token: "stale-token" }));
    await oldRejection;
    await signingOut;
    expect(calls.filter((url) => url.endsWith("/account"))).toHaveLength(1);
    expect(calls.at(-1)).toContain("/logout");
  });
  it("rejects a streamed old-server body after switching servers", async () => {
    let finishBody!: () => void;
    const body = new ReadableStream<Uint8Array>({ start(controller) { finishBody = () => { controller.enqueue(new TextEncoder().encode(JSON.stringify({ items: [], order_revision: "old" }))); controller.close(); }; } });
    const fetchMock = vi.fn().mockResolvedValue(new Response(body, { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { getCategoryTree, setServerAddress } = await import("./client");
    const request = getCategoryTree("expense");
    const rejection = expect(request).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    setServerAddress("https://new.example");
    finishBody();
    await rejection;
  });
});

describe("failed logout", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("reports the failure and does not silently refresh the old session", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(jsonResponse({ error: { code: "UNAUTHORIZED", message: "expired" } }, 401));
    vi.stubGlobal("fetch", fetchMock);
    const { logout, getAccount } = await import("./client");
    await expect(logout()).rejects.toThrow("offline");
    await expect(getAccount()).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("account draft versions", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("uses the ETag of the draft's source even after an unrelated account reload", async () => {
    const body = { id: 1, email: "user@example.com" };
    const response = (tag: string, status = 200) => new Response(JSON.stringify(status === 200 ? body : { error: { code: "PRECONDITION_FAILED", message: "Stale" } }), { status, headers: { "Content-Type": "application/json", ETag: tag } });
    const fetchMock = vi.fn().mockResolvedValueOnce(response('"v1"')).mockResolvedValueOnce(response('"v2"')).mockResolvedValueOnce(response('"v2"', 412));
    vi.stubGlobal("fetch", fetchMock);
    const { getAccount, updateAccount } = await import("./client");
    const draftBase = await getAccount(); await getAccount();
    await expect(updateAccount({ email: "draft@example.com" }, draftBase)).rejects.toMatchObject({ status: 412 });
    expect((fetchMock.mock.calls[2][0] as Request).headers.get("If-Match")).toBe('"v1"');
  });
});

describe("currency conversion job recovery", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("reuses the create key after a lost response and a module reload", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("lost response")).mockResolvedValueOnce(jsonResponse({ id: "job-1" }, 201)); vi.stubGlobal("fetch", fetchMock);
    const account = { id: 1 } as import("./client").Account;
    const first = await import("./client"); await expect(first.createCurrencyJob(account, "EUR")).rejects.toThrow();
    vi.resetModules(); const second = await import("./client"); await second.createCurrencyJob(account, "EUR");
    const initial = fetchMock.mock.calls[0][0] as Request; const retry = fetchMock.mock.calls[1][0] as Request;
    expect(initial.headers.get("Idempotency-Key")).toBeTruthy(); expect(retry.headers.get("Idempotency-Key")).toBe(initial.headers.get("Idempotency-Key"));
  });
});


describe("recovered creation keys", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("retains a currency create key on failed lookup and clears only the recovered account and server key", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(jsonResponse({ id: "job" }));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./client"); const account = { id: 1 } as import("./client").Account;
    const key = api.currencyJobCreateKey(account, "EUR");
    const otherAccount = `openbudget.currency-write:${api.getServerAddress()}:2:create:{}`;
    const otherServer = 'openbudget.currency-write:https://other.example:1:create:{}';
    localStorage.setItem(otherAccount, key); localStorage.setItem(otherServer, key);
    await expect(api.getCurrencyJobByKey(account, key)).rejects.toThrow();
    expect(api.currencyJobCreateKey(account, "EUR")).toBe(key);
    await api.getCurrencyJobByKey(account, key);
    expect(api.currencyJobCreateKey(account, "EUR")).not.toBe(key);
    expect(localStorage.getItem(otherAccount)).toBe(key); expect(localStorage.getItem(otherServer)).toBe(key);
  });
  it("generates a fresh upload identity after recovery for the same file", async () => {
    const nativeCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", { randomUUID: () => nativeCrypto.randomUUID(), subtle: { digest: async () => new Uint8Array([1, 2, 3]).buffer } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ id: "import" })));
    const api = await import("./client"); const account = { id: 1 } as import("./client").Account;
    const file = { arrayBuffer: async () => new Uint8Array([1]).buffer } as File;
    const first = await api.importUploadKey(account, file, "csv");
    expect(await api.importUploadKey(account, file, "csv")).toBe(first);
    await api.getImportByKey(account, first);
    expect(await api.importUploadKey(account, file, "csv")).not.toBe(first);
  });
  it("clears the recovered upload key only after a successful status lookup", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(jsonResponse({ id: "import" }));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./client"); const account = { id: 1 } as import("./client").Account;
    const prefix = `openbudget.currency-write:${api.getServerAddress()}:1:import-upload:`;
    const identity = `${prefix}{"digest":"abc"}`; const other = `openbudget.currency-write:${api.getServerAddress()}:2:import-upload:{}`;
    localStorage.setItem(identity, "upload-key"); localStorage.setItem(other, "upload-key");
    await expect(api.getImportByKey(account, "upload-key")).rejects.toThrow();
    expect(localStorage.getItem(identity)).toBe("upload-key");
    await api.getImportByKey(account, "upload-key");
    expect(localStorage.getItem(identity)).toBeNull(); expect(localStorage.getItem(other)).toBe("upload-key");
  });
});

describe("non-JSON endpoint errors", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); vi.resetModules(); });
  it("returns a useful API error for a plain 404 response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not found", { status: 404 })));
    const { getOverview } = await import("./client");
    await expect(getOverview({ period: "all" })).rejects.toMatchObject({ status: 404, message: "Request failed." });
  });
});
