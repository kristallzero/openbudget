import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, CurrencyJob } from "../../api/client";
import { CurrencySettings } from "./CurrencySettings";
const api = vi.hoisted(() => ({
  APIError: class APIError extends Error {
    constructor(message: string, readonly status: number) { super(message); }
  },
  getServerAddress: () => "https://server.example", createCurrencyJob: vi.fn(), getCurrencyJob: vi.fn(), getCurrencyJobByKey: vi.fn(), currencyJobCreateKey: vi.fn(() => "key"), resolveCurrencyJobRow: vi.fn(), changeCurrencyJob: vi.fn(), getAccount: vi.fn(),
})); vi.mock("../../api/client", () => api);
const account: Account = { id: 1, email: "test@example.com", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" } };
const job: CurrencyJob = { id: "job-1", target_currency: "EUR", status: "preparing", etag: '"v1"', stale: false, missing_count: 1, approval_count: 0, income: "0.00", expense: "0.00", net: "0.00", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", rows: [{ record_id: 5, record: { id: 5, category: { id: 1, name: "Food" }, record_type: "expense", occurred_on: "2026-01-01", amount: "1.00", currency: "USD", description: null, conversion: { source_currency: "USD", source_amount: "1.00", source_precision: 2, target_currency: "USD", rate: "1", requested_date: "2026-01-01", effective_date: "2026-01-01", source: "identity", converted_amount: "1.00" }, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: '"r1"' }, proposal: null, manual_approval_required: false, approved: false }] };
beforeEach(() => { api.getCurrencyJob.mockResolvedValue(job); }); afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); });
function renderSettings() { return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><MemoryRouter><CurrencySettings account={account} onAccountChange={vi.fn()} /></MemoryRouter></QueryClientProvider>); }
function prepare() {
  fireEvent.change(screen.getByLabelText("New main currency"), { target: { value: "EUR" } });
  fireEvent.click(screen.getByRole("button", { name: "Prepare preview" }));
}
describe("main currency conversion", () => {
  it("requires missing rates to be resolved before apply", async () => {
    const proposal = { ...job.rows[0].record.conversion, target_currency: "EUR", source: "manual" as const, rate: "1.25", converted_amount: "1.25" };
    const resolved = { ...job, etag: '"v2"', missing_count: 0, approval_count: 1, rows: [{ ...job.rows[0], proposal, manual_approval_required: true }] };
    api.createCurrencyJob.mockResolvedValue(job);
    api.resolveCurrencyJobRow.mockResolvedValue(resolved);
    renderSettings();
    prepare();
    await screen.findByText(/1 historical rate missing/);
    expect((screen.getByRole("button", { name: "Apply change" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Review rates" }));
    fireEvent.click(screen.getByRole("button", { name: "Review missing rate" }));
    fireEvent.change(screen.getByLabelText("1$ in €"), { target: { value: "1,25" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm manual entry" }));
    await waitFor(() => expect(api.resolveCurrencyJobRow).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ etag: '"v1"' }), 5, { manual_rate: "1.25" }));
    expect(await screen.findByRole("button", { name: "Confirm this rate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply main currency change" })).toBeNull();
  });
  it("recovers a previously saved job after reload", async () => {
    localStorage.setItem("openbudget.currency-job:https://server.example:1", "job-1"); renderSettings();
    expect(await screen.findByText(/1 historical rate missing/)).toBeTruthy(); expect(api.getCurrencyJob).toHaveBeenCalledWith("job-1");
  });
  it("blocks stale previews and refreshes with the current job version", async () => {
    const stale = { ...job, stale: true }; api.createCurrencyJob.mockResolvedValue(stale); api.getCurrencyJob.mockResolvedValue(stale); api.changeCurrencyJob.mockResolvedValue({ ...stale, stale: false }); renderSettings();
    prepare();
    expect(await screen.findByText(/History changed/)).toBeTruthy(); expect((screen.getByRole("button", { name: "Apply change" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Refresh rates" })); await waitFor(() => expect(api.changeCurrencyJob.mock.calls[0]?.[0]).toEqual(account)); expect(api.changeCurrencyJob.mock.calls[0]?.[2]).toBe("refresh");
  });
  it("requires approval then applies the whole-history conversion", async () => {
    const proposal = { ...job.rows[0].record.conversion, target_currency: "EUR", source: "manual" as const, rate: "0.9", converted_amount: "0.90" };
    const awaiting = { ...job, missing_count: 0, approval_count: 1, rows: [{ ...job.rows[0], proposal, manual_approval_required: true }] };
    const ready = { ...awaiting, etag: '"v2"', approval_count: 0, rows: [{ ...awaiting.rows[0], approved: true }] }; const applied = { ...ready, status: "applied" as const };
    api.createCurrencyJob.mockResolvedValue(awaiting); api.getCurrencyJob.mockResolvedValue(awaiting); api.resolveCurrencyJobRow.mockResolvedValue(ready); api.changeCurrencyJob.mockResolvedValue(applied); api.getAccount.mockResolvedValue({ ...account, preferences: { ...account.preferences, main_currency: "EUR" } });
    renderSettings();
    prepare();
    fireEvent.click(await screen.findByRole("button", { name: "Review rates" }));
    fireEvent.click(screen.getByRole("button", { name: "Review manual rate" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm this rate" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply main currency change" }));
    expect(await screen.findByRole("heading", { name: "Main currency changed", level: 2 })).toBeTruthy();
    expect(api.changeCurrencyJob.mock.calls[0]?.[2]).toBe("apply");
  });
  it("can cancel and start over without applying", async () => {
    api.createCurrencyJob.mockResolvedValue(job); api.changeCurrencyJob.mockResolvedValue({ ...job, status: "cancelled" }); renderSettings();
    prepare();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" })); fireEvent.click(await screen.findByRole("button", { name: "Start another change" }));
    expect(screen.getByLabelText("New main currency")).toBeTruthy(); expect(api.changeCurrencyJob.mock.calls[0]?.[2]).toBe("cancel");
  });

  it("allows a manual correction to an automatically proposed rate", async () => {
    const proposal = { ...job.rows[0].record.conversion, target_currency: "EUR", source: "frankfurter" as const, rate: "0.9", converted_amount: "0.90" };
    const automatic = { ...job, missing_count: 0, rows: [{ ...job.rows[0], proposal }] };
    api.createCurrencyJob.mockResolvedValue(automatic); api.getCurrencyJob.mockResolvedValue(automatic); api.resolveCurrencyJobRow.mockResolvedValue(automatic); renderSettings();
    prepare();
    fireEvent.click(await screen.findByRole("button", { name: /transactions have verified rates/ }));
    fireEvent.click(screen.getByRole("button", { name: /Food/ }));
    fireEvent.change(screen.getByLabelText("1$ in €"), { target: { value: "1.10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rate" }));
    await waitFor(() => expect(api.resolveCurrencyJobRow.mock.calls[0]?.[3]).toEqual({ manual_rate: "1.10" }));
  });

  it("retries account synchronization after recovering an applied job", async () => {
    const applied = { ...job, status: "applied" as const }; api.getCurrencyJob.mockResolvedValue(applied); api.getAccount.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ...account, preferences: { ...account.preferences, main_currency: "EUR" } });
    localStorage.setItem("openbudget.currency-job:https://server.example:1", "job-1"); const onAccountChange = vi.fn();
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><CurrencySettings account={account} onAccountChange={onAccountChange} /></MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Retry account sync" }));
    await waitFor(() => expect(onAccountChange).toHaveBeenCalledWith(expect.objectContaining({ preferences: expect.objectContaining({ main_currency: "EUR" }) })));
    expect(api.getAccount).toHaveBeenCalledTimes(2);
  });

  it("verifies the stored job after a lost apply response before showing success", async () => {
    const ready = { ...job, missing_count: 0, rows: [] };
    const applied = { ...ready, status: "applied" as const };
    api.createCurrencyJob.mockResolvedValue(ready);
    api.getCurrencyJob.mockResolvedValueOnce(ready).mockResolvedValue(applied);
    api.changeCurrencyJob.mockRejectedValueOnce(new TypeError("Network disconnected"));
    api.getAccount.mockResolvedValue({ ...account, preferences: { ...account.preferences, main_currency: "EUR" } });
    renderSettings();
    prepare();
    fireEvent.click(await screen.findByRole("button", { name: "Apply main currency change" }));
    expect(await screen.findByRole("heading", { name: "Currency change status not confirmed", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply main currency change" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check change status" }));
    expect(await screen.findByRole("heading", { name: "Main currency changed", level: 2 })).toBeTruthy();
    expect(api.changeCurrencyJob).toHaveBeenCalledTimes(1);
  });

});
