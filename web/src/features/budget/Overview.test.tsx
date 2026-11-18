import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account, OverviewReport } from "../../api/client";
import { Overview } from "./Overview";
const api = vi.hoisted(() => ({ getOverview: vi.fn(), listRecords: vi.fn(), getCategoryTree: vi.fn(), getServerAddress: () => "https://server.example" })); vi.mock("../../api/client", () => api);
const account: Account = { id: 1, email: "test@example.com", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" } };
const report: OverviewReport = { currency: "USD", date_from: "2026-11-03", date_to: "2026-11-10", summary: { income: "10.00", expense: "3.00", net: "7.00" }, buckets: [{ start: "2026-11-01", end: "2026-11-07", income: "10.00", expense: "3.00", net: "7.00" }], originals: [], income_categories: { total: "0", items: [] }, expense_categories: { total: "3.00", items: [{ category: { id: 7, name: "Food" }, amount: "3.00", percentage: 100 }] } };
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); });
function setup(path = "/dashboard?period=custom&from=2026-11-03&to=2026-11-10") { api.getOverview.mockResolvedValue(report); api.listRecords.mockResolvedValue({ items: [], next_cursor: null }); return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><Overview account={account} /></MemoryRouter></QueryClientProvider>); }
describe("overview period and drill-down", () => {
  it("retains a pending scroll restoration across Strict Mode effect cleanup", async () => {
    const key = "openbudget.overview-scroll:https://server.example:1";
    api.listRecords.mockResolvedValue({ items: [], next_cursor: null });
    sessionStorage.setItem(key, "304.5");
    const frames = new Map<number, FrameRequestCallback>(); let sequence = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { const id = ++sequence; frames.set(id, callback); return id; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["overview", { period: "all", level: 1, interval: "month" }], report);
    render(<StrictMode><QueryClientProvider client={client}><MemoryRouter initialEntries={["/dashboard?period=all"]}><Overview account={account} /></MemoryRouter></QueryClientProvider></StrictMode>);
    await act(async () => { for (const frame of frames.values()) frame(0); frames.clear(); });
    expect(scroll).toHaveBeenCalledWith(0, 304.5);
    expect(sessionStorage.getItem(key)).toBeNull();
  });
  it("keeps the applied period when a draft is cancelled and requests unbounded all-time only on apply", async () => {
    setup(); await screen.findByRole("heading", { name: "Expenses by category" });
    fireEvent.click(screen.getByRole("button", { name: /Period:/ })); fireEvent.click(screen.getByRole("button", { name: "All time" })); fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: /03.11.2026/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Period:/ })); fireEvent.click(screen.getByRole("button", { name: "All time" })); fireEvent.click(screen.getByRole("button", { name: "Apply period" }));
    await waitFor(() => expect(api.getOverview).toHaveBeenLastCalledWith(expect.objectContaining({ period: "all" })));
    const request = api.getOverview.mock.calls.at(-1)?.[0]; expect(request).not.toHaveProperty("date_from"); expect(request).not.toHaveProperty("date_to");
  });
  it("clips bucket drill-down to the applied inclusive period", async () => {
    setup("/dashboard?period=custom&from=2026-11-03&to=2026-11-10&detail=series");
    const table = await screen.findByRole("table"); const link = within(table).getByRole("link", { name: /01.11.2026/ });
    expect(link.getAttribute("href")).toContain("from=2026-11-03"); expect(link.getAttribute("href")).toContain("to=2026-11-07"); expect(link.getAttribute("href")).toContain("return=");
  });
  it("shows an empty state instead of zero axis ticks", async () => {
    setup(); api.getOverview.mockResolvedValue({ ...report, buckets: [{ ...report.buckets[0], income: "0", expense: "0" }] });
    // Trigger a fresh report request with the empty data.
    fireEvent.click(await screen.findByRole("button", { name: /Period:/ })); fireEvent.click(screen.getByRole("button", { name: "All time" })); fireEvent.click(screen.getByRole("button", { name: "Apply period" }));
    expect(await screen.findByText("No transactions in this period.")).toBeTruthy();
  });
  it("uses the income token for positive net and no leading plus", async () => {
    setup(); const amount = await screen.findByText("7.00$"); expect(amount.textContent).not.toContain("+"); expect(amount.parentElement?.className).toContain("positive");
  });
  it("restores the last applied period after navigating away and returning", async () => {
    const first = setup("/dashboard?period=all"); await screen.findByRole("heading", { name: "Expenses by category" });
    first.unmount(); setup("/dashboard");
    await waitFor(() => expect(api.getOverview).toHaveBeenLastCalledWith(expect.objectContaining({ period: "all" })));
    expect(await screen.findByRole("button", { name: /Period: All time/ })).toBeTruthy();
  });
  it("passes direct category scope to the journal", async () => {
    setup("/dashboard?period=all&detail=categories&category=7");
    fireEvent.change(await screen.findByLabelText("Category scope"), { target: { value: "direct" } });
    await waitFor(() => expect(api.getOverview).toHaveBeenLastCalledWith(expect.objectContaining({ category_id: 7, subtree: false })));
    expect((await screen.findByRole("link", { name: "View transactions" })).getAttribute("href")).toContain("subtree=false");
  });

  it("restores overview scroll after following a contributing transaction link", async () => {
    Object.defineProperty(window, "scrollY", { configurable: true, value: 425 }); const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const first = setup(); fireEvent.click(await screen.findByRole("link", { name: /Food/ })); first.unmount();
    setup(); await waitFor(() => expect(scroll).toHaveBeenCalledWith(0, 425));
  });

  it("fetches a bounded recent journal and renders the returned records", async () => {
    setup();
    api.listRecords.mockResolvedValue({ items: [{
      id: 20, category: { id: 3, name: "Groceries" }, record_type: "expense",
      amount: "3.00", currency: "USD", created_at: "2026-11-08T14:20:00Z", description: "Weekly shopping",
    }], next_cursor: null });
    api.getCategoryTree.mockResolvedValue({ items: [
      { id: 2, name: "Food", parent_id: null, children: [{ id: 3, name: "Groceries", parent_id: 2, children: [] }] },
    ] });
    expect(await screen.findByText("Weekly shopping")).toBeTruthy();
    expect(await screen.findByText("Food → Groceries")).toBeTruthy();
    expect(screen.getByText("−3.00$")).toBeTruthy();
    expect(api.listRecords).toHaveBeenCalledWith({ record_type: "all", sort: "occurred_on", direction: "desc", limit: 3 });
  });

  it("uses a daily overview and weekly detailed chart until an interval is chosen", async () => {
    setup("/dashboard?period=month&year=2026&month=11");
    await screen.findByRole("heading", { name: "Income and expenses" });
    expect(api.getOverview).toHaveBeenLastCalledWith(expect.objectContaining({ interval: "day" }));
    fireEvent.click(screen.getAllByRole("button", { name: "View details" })[1]);
    await waitFor(() => expect(api.getOverview).toHaveBeenLastCalledWith(expect.objectContaining({ interval: "week" })));
    fireEvent.click(screen.getByRole("button", { name: "Interval: week" }));
    fireEvent.click(screen.getByRole("button", { name: "Fortnight" }));
    await waitFor(() => expect(api.getOverview).toHaveBeenLastCalledWith(expect.objectContaining({ interval: "fortnight" })));
  });

});
