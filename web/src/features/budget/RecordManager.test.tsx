import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, Link, MemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, Category, RecordItem } from "../../api/client";
import { RecordManager } from "./RecordManager";
const api = vi.hoisted(() => ({ server: "https://server.example", APIError: class APIError extends Error { status = 412; code = ""; }, exportRecords: vi.fn(), createCategory: vi.fn(), createRecord: vi.fn(), deleteRecord: vi.fn(), getExchangeQuote: vi.fn(), getRecord: vi.fn(), getServerAddress: () => api.server, getCategoryTree: vi.fn(), listRecords: vi.fn(), moveRecord: vi.fn(), updateAccount: vi.fn(), updateRecord: vi.fn() }));
vi.mock("../../api/client", () => api);
const account: Account = { id: 1, email: "test@example.com", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" } };
const category: Category = { id: 1, name: "Food", parent_id: null, children: [], record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: '"v1"' };
const record: RecordItem = { id: 5, category: { id: 1, name: "Food" }, record_type: "expense", occurred_on: "2026-11-14", amount: "10.00", currency: "EUR", description: "Lunch", conversion: { source_currency: "EUR", source_amount: "10.00", source_precision: 2, target_currency: "USD", rate: "1.25", requested_date: "2026-11-14", effective_date: "2026-11-13", source: "frankfurter", converted_amount: "12.50" }, created_at: "2026-11-14T10:00:00Z", updated_at: "2026-11-14T10:00:00Z", etag: '"v1"' };
beforeEach(() => { api.server = "https://server.example"; api.getCategoryTree.mockImplementation(async (type) => ({ items: type === "expense" ? [category] : [], order_revision: "o1" })); api.listRecords.mockResolvedValue({ items: [], next_cursor: null, order_revision: "r1" }); });
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.resetAllMocks(); });
function renderManager(compose = true) { return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><MemoryRouter initialEntries={[compose ? "/records?compose=new" : "/records"]}><RecordManager categories={[category]} recordType="expense" account={account} onAccountChange={vi.fn()} onRecordTypeChange={vi.fn()} /></MemoryRouter></QueryClientProvider>); }
function chooseFood() {
  fireEvent.click(screen.getByRole("button", { name: /^Category:/ }));
  fireEvent.click(screen.getByRole("button", { name: "Food" }));
}
function chooseCurrency(code: "EUR" | "USD") {
  fireEvent.click(screen.getByRole("button", { name: /^Currency:/ }));
  fireEvent.change(screen.getByLabelText("Search currencies"), { target: { value: code } });
  fireEvent.click(screen.getByRole("button", { name: code === "EUR" ? /Euro/ : /US Dollar/i }));
}
function chooseDate(date: string) {
  fireEvent.click(screen.getByRole("button", { name: /^Transaction date:/ }));
  fireEvent.click(screen.getByRole("button", { name: "Enter date manually" }));
  fireEvent.change(screen.getByLabelText("Transaction date"), { target: { value: date } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
}
describe("journal filter restoration", () => {
  it("restores the active journal page after visiting categories", async () => {
    api.listRecords.mockImplementation(async ({ cursor }) => cursor
      ? { items: [record], next_cursor: null, order_revision: "r1" }
      : { items: [], next_cursor: "page-2", order_revision: "r1" });
    const router = createMemoryRouter([
      { path: "/records", element: <RecordManager categories={[category]} recordType="expense" account={account} onAccountChange={vi.fn()} onRecordTypeChange={vi.fn()} /> },
      { path: "/categories", element: <Link to="/records">Back to transactions</Link> },
    ], { initialEntries: ["/records?currency=EUR"] });
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    expect(await screen.findByRole("button", { name: /^Edit · Food/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Categories" }));
    fireEvent.click(await screen.findByRole("link", { name: "Back to transactions" }));
    expect(await screen.findByRole("button", { name: /^Edit · Food/ })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("uses fresh cursors to locate a record after a saved edit invalidates the active page", async () => {
    let changed = false;
    api.listRecords.mockImplementation(async ({ cursor }) => {
      if (cursor === "old" && changed) {
        const error = new api.APIError("stale");
        error.code = "VALIDATION_ERROR";
        throw error;
      }
      return cursor ? { items: [record], next_cursor: null, order_revision: changed ? "r2" : "r1" }
        : { items: [], next_cursor: changed ? "new" : "old", order_revision: changed ? "r2" : "r1" };
    });
    api.updateRecord.mockImplementation(async () => { changed = true; return record; });
    renderManager(false);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Edit · Food/ }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "11.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.listRecords).toHaveBeenCalledWith(expect.objectContaining({ cursor: "new", record_type: "all" }), expect.any(AbortSignal)));
    expect(await screen.findByRole("button", { name: /^Edit · Food/ })).toBeTruthy();
  });
  it("initializes the visible date and amount controls from restored URL filters", async () => {
    localStorage.setItem("openbudget.journal:https://server.example:1", "from=2026-11-01&min=7.00");
    renderManager(false);
    fireEvent.click(await screen.findByRole("button", { name: "Filters" }));
    expect((screen.getByLabelText("Transaction date · from") as HTMLInputElement).value).toBe("01.11.2026");
    expect((screen.getByLabelText("Minimum ($)") as HTMLInputElement).value).toBe("7.00");
  });
  it("returns to saved filters after cancelling a separate new-transaction route", async () => {
    localStorage.setItem("openbudget.journal:https://server.example:1", "currency=EUR&description=lunch");
    renderManager();
    expect(screen.getByLabelText("Amount")).toBeTruthy();
    expect(api.listRecords).not.toHaveBeenCalledWith(expect.objectContaining({ currency: "EUR" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(api.listRecords).toHaveBeenCalledWith(expect.objectContaining({ currency: "EUR", description: "lunch" })));
  });
  it("restores applied filters after navigation and keeps an intentional clear", async () => {
    const manager = <RecordManager categories={[category]} recordType="expense" account={account} onAccountChange={vi.fn()} onRecordTypeChange={vi.fn()} />;
    const router = createMemoryRouter([{ path: "/records", element: <><Link to="/settings">Settings</Link>{manager}</> }, { path: "/settings", element: <Link to="/records">Transactions</Link> }], { initialEntries: ["/records?currency=EUR&description=lunch"] });
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    await waitFor(() => expect(api.listRecords).toHaveBeenCalledWith(expect.objectContaining({ currency: "EUR", description: "lunch" })));
    fireEvent.click(screen.getByRole("link", { name: "Settings" })); fireEvent.click(await screen.findByRole("link", { name: "Transactions" }));
    await waitFor(() => expect(router.state.location.search).toContain("currency=EUR"));
    await router.navigate("/records?type=income");
    await waitFor(() => expect(api.listRecords).toHaveBeenCalledWith(expect.objectContaining({ record_type: "income" })));
    expect(router.state.location.search).not.toContain("currency");
    fireEvent.click(screen.getByRole("button", { name: "Filters" })); fireEvent.change(screen.getByLabelText("Type"), { target: { value: "all" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(localStorage.getItem("openbudget.journal:https://server.example:1")).toBe(""));
    fireEvent.click(screen.getByRole("link", { name: "Settings" })); fireEvent.click(await screen.findByRole("link", { name: "Transactions" }));
    expect(router.state.location.search).toBe("");
  });
  it("isolates saved filters by account and server and does not restore into new drafts", async () => {
    localStorage.setItem("openbudget.journal:https://server.example:1", "currency=EUR");
    const view = renderManager(); expect(screen.getByLabelText("Amount")).toBeTruthy(); expect(api.listRecords).not.toHaveBeenCalledWith(expect.objectContaining({ currency: "EUR" })); view.unmount();
    api.server = "https://other.example"; const other = renderManager(false);
    await waitFor(() => expect(api.listRecords).toHaveBeenLastCalledWith(expect.not.objectContaining({ currency: "EUR" }))); other.unmount();
    api.server = "https://server.example";
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/records"]}><RecordManager categories={[category]} recordType="expense" account={{ ...account, id: 2 }} onAccountChange={vi.fn()} onRecordTypeChange={vi.fn()} /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(api.listRecords).toHaveBeenLastCalledWith(expect.not.objectContaining({ currency: "EUR" })));
  });
});
describe("transaction editing", () => {
  it("identifies drag targets by type, category, amount, date and description", async () => {
    api.listRecords.mockResolvedValue({ items: [record], next_cursor: null, order_revision: "o1" });
    renderManager(false);
    expect(await screen.findByRole("row", { name: "Expense, Food, 10.00€, 14.11.2026, Lunch" })).toBeTruthy();
  });
  it("preserves partial input and rejects excess currency precision", async () => {
    renderManager(); chooseFood();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1," } });
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("1,");
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1.001" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("alert")).toBeTruthy(); expect(api.createRecord).not.toHaveBeenCalled();
  });
  it("keeps the transaction draft when creating and selecting a category", async () => {
    const created = { ...category, id: 2, name: "Coffee" }; api.createCategory.mockResolvedValue(created);
    api.getCategoryTree.mockImplementation(async (type) => ({ items: type === "expense" ? [category, created] : [], order_revision: "o2" })); renderManager();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12,50" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));
    fireEvent.change(screen.getByLabelText("Category name"), { target: { value: "Coffee" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Category: Coffee" })).toBeTruthy());
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("12,50");
    expect((screen.getByLabelText("Description") as HTMLInputElement).value).toBe("Draft");
  });
  it("uses the displayed quote token for a foreign-currency save", async () => {
    api.getExchangeQuote.mockResolvedValue({ base: "EUR", target: "USD", token: "signed", observation: { rate: "1.25", requested_date: "2026-11-14", effective_date: "2026-11-13", source: "frankfurter" } }); api.createRecord.mockResolvedValue(record); renderManager();
    chooseFood();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "10,00" } });
    chooseDate("14.11.2026");
    chooseCurrency("EUR");
    expect(await screen.findByText(/1.25/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledWith(expect.objectContaining({ amount: "10.00", currency: "EUR", occurred_on: "2026-11-14", quote_token: "signed" })));
  });
  it("retains the snapshot when only the date changes", async () => {
    api.listRecords.mockResolvedValue({ items: [record], next_cursor: null, order_revision: "r1" }); api.updateRecord.mockResolvedValue(record); renderManager(false);
    fireEvent.click(await screen.findByRole("button", { name: /^Edit ·/ }));
    chooseDate("15.11.2026");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateRecord).toHaveBeenCalled());
    expect(api.updateRecord.mock.calls[0][1]).toEqual(expect.objectContaining({ occurred_on: "2026-11-15" }));
    expect(api.updateRecord.mock.calls[0][1]).not.toHaveProperty("quote_token");
    expect(api.getExchangeQuote).not.toHaveBeenCalled();
  });
  it("waits for the foreign-currency quote before enabling save", async () => {
    api.getExchangeQuote.mockImplementation(() => new Promise(() => {})); renderManager();
    chooseCurrency("EUR");
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Enter a manual rate" }));
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("uses the server cursor and resets to the first page when type changes", async () => {
    api.listRecords.mockImplementation(async (filters) => ({ items: [], next_cursor: filters.cursor ? null : "opaque", order_revision: "r1" })); renderManager(false);
    await waitFor(() => expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(api.listRecords).toHaveBeenCalledWith(expect.objectContaining({ record_type: "all", cursor: "opaque" })));
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await waitFor(() => expect(api.listRecords).toHaveBeenCalledWith(expect.objectContaining({ record_type: "income" })));
    const last = api.listRecords.mock.calls.at(-1)?.[0]; expect(last).not.toHaveProperty("cursor");
  });
  it("moves the selected transaction with the current ordering revision", async () => {
    api.listRecords.mockResolvedValue({ items: [record], next_cursor: null, order_revision: "revision-7" }); api.moveRecord.mockResolvedValue({ record, order_revision: "revision-8" }); renderManager(false);
    fireEvent.click(await screen.findByRole("button", { name: /^Edit ·/ }));
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    fireEvent.change(screen.getByLabelText("New date"), { target: { value: "16.11.2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(api.moveRecord).toHaveBeenCalledWith(record, { occurred_on: "2026-11-16", order_revision: "revision-7" }));
  });
  it("blocks route navigation while a draft is dirty", async () => {
    const router = createMemoryRouter([{ path: "/records", element: <><Link to="/settings">Settings</Link><RecordManager categories={[category]} recordType="expense" account={account} onAccountChange={vi.fn()} onRecordTypeChange={vi.fn()} /></> }, { path: "/settings", element: <h1>Settings page</h1> }], { initialEntries: ["/records?compose=new"] });
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1," } });
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("1,");
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await screen.findByRole("heading", { name: "Settings page" })).toBeTruthy();
  });

  it("offers a manual rate when automatic quotes fail", async () => {
    api.getExchangeQuote.mockRejectedValue(new Error("unavailable")); api.createRecord.mockResolvedValue(record); renderManager();
    chooseFood();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1,25" } });
    chooseCurrency("EUR");
    expect(await screen.findByText(/Rate unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enter a manual rate" }));
    expect(screen.getByRole("heading", { name: "Rate unavailable" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry loading" }));
    await waitFor(() => expect(api.getExchangeQuote).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText("1€ in $"), { target: { value: "1,2345" } });
    fireEvent.click(screen.getByRole("button", { name: "Save manual rate" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledWith(expect.objectContaining({ amount: "1.25", currency: "EUR", manual_rate: "1.2345" })));
  });
  it("retains the edit draft while refreshing a stale record version", async () => {
    api.listRecords.mockResolvedValue({ items: [record], next_cursor: null, order_revision: "r1" }); api.updateRecord.mockRejectedValueOnce(new api.APIError("stale")); api.getRecord.mockResolvedValue({ ...record, etag: '"v2"' }); api.updateRecord.mockResolvedValueOnce(record); renderManager(false);
    fireEvent.click(await screen.findByRole("button", { name: /^Edit ·/ }));
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Draft note" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(api.getRecord).toHaveBeenCalledWith(5));
    expect((screen.getByLabelText("Description") as HTMLInputElement).value).toBe("Draft note");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateRecord).toHaveBeenLastCalledWith(expect.objectContaining({ etag: '"v2"' }), expect.objectContaining({ description: "Draft note" })));
  });
  it("requires explicit confirmation before deleting", async () => {
    api.listRecords.mockResolvedValue({ items: [record], next_cursor: null, order_revision: "r1" }); api.deleteRecord.mockResolvedValue(undefined); renderManager(false);
    fireEvent.click(await screen.findByRole("button", { name: /^Edit ·/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    expect(api.deleteRecord).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" })); expect(api.deleteRecord).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete transaction" }));
    await waitFor(() => expect(api.deleteRecord.mock.calls[0]?.[0]).toEqual(record));
  });

  it("restarts the first page after a stale cursor without clearing filters", async () => {
    api.listRecords.mockImplementation(async (filters) => { if (filters.cursor) throw new Error("Cursor is invalid or the journal changed."); return { items: [], next_cursor: "stale", order_revision: "r1" }; });
    renderManager(false);
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(api.listRecords.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ record_type: "income" })));
    expect(api.listRecords.mock.calls.at(-1)?.[0]).not.toHaveProperty("cursor");
  });
  it("shows date filter errors inside the active dialog", () => {
    renderManager(false); fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(screen.getByLabelText("Transaction date · from"), { target: { value: "31.02.2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const dialog = screen.getByRole("dialog", { name: "Filters" });
    expect(dialog.textContent).toContain("Enter a valid date range.");
  });
  it("distinguishes income and expense in the mixed list", async () => {
    api.listRecords.mockResolvedValue({ items: [record, { ...record, id: 6, record_type: "income" }], next_cursor: null, order_revision: "r1" }); renderManager(false);
    expect(await screen.findByRole("row", { name: /Expense, Food, 10.00€/ })).toBeTruthy();
    expect(screen.getByRole("row", { name: /Income, Food, 10.00€/ })).toBeTruthy();
    expect(screen.getByText("−10.00€")).toBeTruthy();
    expect(screen.getByText("+10.00€")).toBeTruthy();
  });
  it("blocks form cancellation and editing while a save is pending", async () => {
    let finish!: (value: RecordItem) => void; api.createRecord.mockImplementation(() => new Promise((resolve) => { finish = resolve; })); renderManager();
    chooseFood();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(api.createRecord).toHaveBeenCalled());
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Amount") as HTMLInputElement).closest("fieldset")?.disabled).toBe(true);
    finish(record);
    await waitFor(() => expect(screen.getByRole("heading", { name: "No transactions yet", level: 1 })).toBeTruthy());
  });

  it("applies original currency, category, amount, creation-time, and date filters", async () => {
    renderManager(false); fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(screen.getByLabelText("Original currency"), { target: { value: "EUR" } });
    await waitFor(() => expect((screen.getByLabelText("Category") as HTMLSelectElement).options.length).toBeGreaterThan(1));
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Category only" }));
    fireEvent.change(screen.getByLabelText("Minimum ($)"), { target: { value: "1,25" } }); fireEvent.change(screen.getByLabelText("Maximum ($)"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Transaction date · from"), { target: { value: "01.11.2026" } }); fireEvent.change(screen.getByLabelText("Transaction date · to"), { target: { value: "30.11.2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Any date" }));
    fireEvent.change(screen.getByLabelText("Created from"), { target: { value: "01.11.2026" } }); fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.listRecords).toHaveBeenLastCalledWith(expect.objectContaining({ currency: "EUR", category_id: 1, subtree: false, amount_min: "1.250", amount_max: "5.000", date_from: "2026-11-01", date_to: "2026-11-30", created_from: "2026-11-01T00:00:00.000Z" })));
  });
  it("rejects reversed amount and creation-time ranges within the filter dialog", () => {
    renderManager(false); fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(screen.getByLabelText("Minimum ($)"), { target: { value: "9" } }); fireEvent.change(screen.getByLabelText("Maximum ($)"), { target: { value: "2" } }); fireEvent.click(screen.getByRole("button", { name: "Apply" })); expect(screen.getByRole("dialog").textContent).toContain("valid amount range");
    fireEvent.change(screen.getByLabelText("Maximum ($)"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Any date" }));
    fireEvent.change(screen.getByLabelText("Created from"), { target: { value: "01.11.2026" } }); fireEvent.change(screen.getByLabelText("From time"), { target: { value: "77:00" } }); fireEvent.click(screen.getByRole("button", { name: "Apply" })); expect(screen.getByRole("dialog").textContent).toContain("valid creation time range");
  });
  it("exports all matching pages using the active filter and selected format", async () => {
    api.exportRecords.mockResolvedValue(new Blob(["file"])); const create = vi.fn(() => "blob:export"); const revoke = vi.fn(); vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke })); const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderManager(false); fireEvent.click(screen.getByRole("button", { name: "Income" }));
    fireEvent.click(screen.getByRole("button", { name: "Export" })); fireEvent.click(screen.getByRole("button", { name: "Excel" })); fireEvent.click(screen.getByRole("button", { name: "Download file" }));
    await waitFor(() => expect(api.exportRecords).toHaveBeenCalledWith(expect.objectContaining({ record_type: "income", format: "xlsx", scope: "filtered" })));
    expect(click).toHaveBeenCalled(); click.mockRestore(); vi.unstubAllGlobals();
  });
  it("requires confirmation when changing currency on an existing transaction", async () => {
    api.listRecords.mockResolvedValue({ items: [record], next_cursor: null, order_revision: "r1" }); api.updateRecord.mockResolvedValue(record); renderManager(false);
    fireEvent.click(await screen.findByRole("button", { name: /^Edit ·/ })); chooseCurrency("USD"); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Confirm the currency change.")).toBeTruthy(); expect(api.updateRecord).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("I confirm the currency change")); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateRecord.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ currency: "USD", currency_change_confirmed: true })));
  });

});
