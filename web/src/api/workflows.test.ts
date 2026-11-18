import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account, Category, CurrencyJob, ImportJob, RecordItem } from "./client";
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", ...headers } });
const record: RecordItem = { id: 1, category: { id: 1, name: "Food" }, record_type: "expense", occurred_on: "2026-01-01", amount: "1.00", currency: "USD", description: null, conversion: { source_currency: "USD", source_amount: "1.00", source_precision: 2, target_currency: "USD", rate: "1", requested_date: "2026-01-01", effective_date: "2026-01-01", source: "identity", converted_amount: "1.00" }, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: '"r1"' };
const category: Category = { id: 1, parent_id: null, name: "Food", children: [], record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: '"c1"' };
const account = { id: 1 } as Account; const job = { id: "job", etag: '"j1"', status: "preparing" } as CurrencyJob; const imported = { id: "import", etag: '"i1"', status: "draft" } as ImportJob;
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.resetModules(); });
describe("versioned API workflows", () => {
  it("sends conditional and idempotent headers for category and record writes", async () => {
    const requests: Request[] = []; vi.stubGlobal("fetch", vi.fn(async (input: Request) => { requests.push(input); const path = new URL(input.url).pathname; if (input.method === "DELETE") return new Response(null, { status: 204 }); if (path.endsWith("/move")) return json(path.includes("categories") ? { category, order_revision: "next" } : { record, order_revision: "next" }); return json(path.includes("categories") ? category : record); }));
    const api = await import("./client"); await api.createCategory({ name: "Food", record_type: "expense" }); await api.updateCategory(category, "Meals"); await api.moveCategory(category, { parent_id: null, order_revision: "o1" }); await api.deleteCategory(1, { category_count: 1, record_count: 0, snapshot: "snapshot" }, category.etag);
    await api.createRecord({ category_id: 1, occurred_on: "2026-01-01", amount: "1.00", currency: "USD" }); await api.updateRecord(record, { description: "Lunch" }); await api.moveRecord(record, { occurred_on: "2026-01-02", order_revision: "o1" }); await api.deleteRecord(record);
    expect(requests).toHaveLength(8); for (const request of requests) expect(request.headers.get("Idempotency-Key")).toBeTruthy();
    for (const request of requests.filter((r) => r.method !== "POST" || r.url.endsWith("/move"))) expect(request.headers.get("If-Match")).toBeTruthy();
  });
  it("fetches exact quote, record and shared overview query", async () => {
    const requests: Request[] = []; vi.stubGlobal("fetch", vi.fn(async (input: Request) => { requests.push(input); const path = new URL(input.url).pathname; if (path.endsWith("/quote")) return json({ base: "EUR", target: "USD", token: "token", observation: { rate: "1.2" } }); if (path.endsWith("/overview")) return json({ currency: "USD" }); if (path.endsWith("/records/1")) return json(record); return json({ items: [], order_revision: "r", next_cursor: null }); }));
    const api = await import("./client"); await api.getExchangeQuote("EUR", "2026-01-01"); await api.getRecord(1); await api.listRecords({ record_type: "all", cursor: "opaque" }); await api.getOverview({ period: "all", interval: "year" });
    expect(requests[0].url).toContain("currency=EUR"); expect(requests[2].url).toContain("cursor=opaque"); expect(requests[3].url).toContain("period=all");
  });
  it("uses job ETags for review, apply, cancel and status recovery", async () => {
    const requests: Request[] = []; vi.stubGlobal("fetch", vi.fn(async (input: Request) => { requests.push(input); return json(job, input.method === "POST" && input.url.endsWith("currency-jobs") ? 201 : 200); }));
    const api = await import("./client"); await api.createCurrencyJob(account, "EUR"); await api.getCurrencyJob("job"); await api.getCurrencyJobByKey(account, "key"); await api.resolveCurrencyJobRow(account, job, 1, { manual_rate: "1.25" }); await api.changeCurrencyJob(account, job, "refresh"); await api.changeCurrencyJob(account, job, "apply"); await api.changeCurrencyJob(account, job, "cancel");
    for (const request of requests.filter((r) => r.method !== "GET")) expect(request.headers.get("Idempotency-Key")).toBeTruthy();
    for (const request of requests.slice(3)) expect(request.headers.get("If-Match")).toBe('"j1"');
  });
  it("loads legacy category and analytics views with the requested scope", async () => {
    const requests: Request[] = []; vi.stubGlobal("fetch", vi.fn(async (request: Request) => { requests.push(request); const path = new URL(request.url).pathname; return json(path.endsWith("/categories") ? { items: [category], order_revision: "revision" } : { items: [] }); }));
    const api = await import("./client");
    expect(await api.listCategories("expense")).toEqual([category]);
    await api.getCategoryDeletionPreview(1); await api.getBreakdown("expense", 2, { date_from: "2026-01-01" }); await api.getTimeSeries();
    expect(requests[1].url).toContain("/categories/1/"); expect(requests[2].url).toContain("level=2"); expect(requests[3].url).toContain("timeseries");
  });
  it("preserves binary exports and sends import mapping and commit versions", async () => {
    const requests: Request[] = []; vi.stubGlobal("fetch", vi.fn(async (input: Request) => { requests.push(input); return new URL(input.url).pathname.endsWith("/exports") ? new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "application/octet-stream" } }) : json(imported); }));
    const api = await import("./client"); const blob = await api.exportRecords({ format: "xlsx", scope: "filtered", record_type: "all" }); expect(blob.size).toBe(3);
    await api.getImport("import"); await api.getImportByKey(account, "upload"); await api.configureImport(account, imported, { columns: {}, currencies: {}, categories: [], decisions: {}, manual_rates: {} }); await api.finishImport(account, imported, "commit", true); await api.finishImport(account, imported, "cancel");
    for (const request of requests.slice(3)) { expect(request.headers.get("If-Match")).toBe('"i1"'); expect(request.headers.get("Idempotency-Key")).toBeTruthy(); }
  });
});
