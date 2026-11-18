import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, ImportJob } from "../../api/client";
import { ImportWorkflow } from "./ImportWorkflow";
const api = vi.hoisted(() => ({ createImport: vi.fn(), configureImport: vi.fn(), finishImport: vi.fn(), getCategoryTree: vi.fn(), getImport: vi.fn(), getImportByKey: vi.fn(), getServerAddress: () => "https://server.example", importUploadKey: vi.fn().mockResolvedValue("upload-key"), ImportUploadError: class ImportUploadError extends Error { sheets: string[] = []; } })); vi.mock("../../api/client", () => api);
const account: Account = { id: 1, email: "test@example.com", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" } };
const job: ImportJob = { id: "job", status: "draft", stale: false, etag: '"v1"', source_format: "csv", table: { columns: ["type", "path", "amount", "currency", "date"], rows: [{ number: 2, values: ["expense", '["Food/Drink","Coffee"]', "1.00", "USD", "2026-01-01"] }] }, configuration: null, rows: [], valid_count: 0, invalid_count: 0, candidate_count: 0, known_count: 0, result: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
beforeEach(() => { api.createImport.mockResolvedValue(job); api.getImport.mockResolvedValue(job); api.getCategoryTree.mockResolvedValue({ items: [], order_revision: "1" }); }); afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); });
function setup() { return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><ImportWorkflow account={account} onClose={vi.fn()} /></QueryClientProvider>); }
describe("import mapping and review", () => {
  it("requires explicit mappings and preserves JSON category path segments", async () => {
    api.configureImport.mockImplementation(async (_account, current, configuration) => ({ ...current, etag: '"v2"', configuration, rows: [{ number: 2, status: "valid" }], valid_count: 1 }));
    setup(); fireEvent.change(screen.getByLabelText("File"), { target: { files: [new File(["data"], "file.csv", { type: "text/csv" })] } }); fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findByRole("button", { name: "Validate data" }) as HTMLButtonElement).disabled).toBe(true);
    for (const [field, column] of [["Type *", "type"], ["Category path *", "path"], ["Amount *", "amount"], ["Currency *", "currency"], ["Date *", "date"]]) fireEvent.change(screen.getByLabelText(field), { target: { value: column } });
    fireEvent.click(screen.getByRole("button", { name: "Validate data" }));
    fireEvent.change(screen.getByLabelText("USD"), { target: { value: "USD" } });
    fireEvent.change(screen.getByLabelText('Expense · Food/Drink › Coffee'), { target: { value: "create" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm these mappings" }));
    await waitFor(() => expect(api.configureImport).toHaveBeenCalled());
    expect(api.configureImport.mock.calls[0][2].categories[0].create_path).toEqual(["Food/Drink", "Coffee"]);
    expect(await screen.findByText(/1 valid/)).toBeTruthy();
  });
  it("requires an explicit duplicate decision and partial-import confirmation", async () => {
    const configured = { ...job, configuration: { columns: { record_type: "type", category_path: "path", amount: "amount", currency: "currency", occurred_on: "date" }, currencies: { USD: "USD" }, categories: [], decisions: {}, manual_rates: {} }, rows: [{ number: 2, status: "candidate" as const, category_path: "Food", amount: "1.00", currency: "USD", occurred_on: "2026-01-01" }, { number: 3, status: "invalid" as const, message: "Invalid" }], valid_count: 1, invalid_count: 1, candidate_count: 1 };
    api.getImport.mockResolvedValue(configured); api.configureImport.mockImplementation(async (_account, current, configuration) => ({ ...current, etag: '"v2"', configuration })); api.finishImport.mockResolvedValue({ ...configured, status: "committed", result: { added: 1, skipped: 0, rejected: 1 } }); localStorage.setItem("openbudget.import:https://server.example:1:job", "job"); setup();
    const action = await screen.findByRole("button", { name: "Import only correct rows…" });
    expect((action as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Review duplicate choices" }));
    fireEvent.click(screen.getByRole("button", { name: "Add as a new transaction" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm duplicate choices" }));
    await waitFor(() => expect(api.configureImport).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: "Import only correct rows…" }));
    expect(api.finishImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Import 1 transaction" }));
    expect(await screen.findByRole("heading", { name: "Import complete", level: 1 })).toBeTruthy();
    expect(api.finishImport.mock.calls[0][2]).toBe("commit");
    expect(api.finishImport.mock.calls[0][3]).toBe(true);
  });
  it("recovers a prior upload when its response was lost", async () => {
    localStorage.setItem("openbudget.import:https://server.example:1:upload", "upload-key"); api.getImportByKey.mockResolvedValue(job); setup();
    fireEvent.click(screen.getByRole("button", { name: "Check upload status" }));
    expect(await screen.findByText("1. File and columns")).toBeTruthy(); expect(api.getImportByKey).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), "upload-key");
  });

});
