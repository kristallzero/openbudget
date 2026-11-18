import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCategory, createRecord, getBreakdown, getCategoryDeletionPreview, getCategoryTree, listCategories } from "../../api/client";
import { BudgetDashboard } from "./BudgetDashboard";

vi.mock("../../api/client", () => ({
  getServerAddress: () => "https://server.example",
  listCategories: vi.fn().mockResolvedValue([]),
  getCategoryTree: vi.fn().mockResolvedValue({ items: [], order_revision: "1" }),
  updateCategory: vi.fn(),
  moveCategory: vi.fn(),
  listRecords: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
  getBreakdown: vi.fn().mockResolvedValue({ total: "0", items: [] }),
  getOverview: vi.fn().mockResolvedValue({ currency: "USD", date_from: null, date_to: null, summary: { income: "0", expense: "0", net: "0" }, buckets: [], originals: [], income_categories: { total: "0", items: [] }, expense_categories: { total: "0", items: [] } }),
  getTimeSeries: vi.fn().mockResolvedValue({ interval: "month", items: [] }),
  logout: vi.fn(),
  createCategory: vi.fn(),
  getCategoryDeletionPreview: vi.fn(),
  deleteCategory: vi.fn(),
  createRecord: vi.fn(),
  getExchangeQuote: vi.fn(),
  getRecord: vi.fn(),
  updateRecord: vi.fn(),
  deleteRecord: vi.fn(),
  updateAccount: vi.fn(),
  getAccount: vi.fn(),
  APIError: class APIError extends Error {},
}));

beforeEach(() => {
  vi.mocked(listCategories).mockReset();
  vi.mocked(listCategories).mockResolvedValue([]);
  vi.mocked(getCategoryTree).mockImplementation(async (type) => ({ items: await listCategories(type), order_revision: "1" }));
  vi.mocked(getBreakdown).mockReset();
  vi.mocked(getBreakdown).mockResolvedValue({ total: "0", items: [] });
  vi.mocked(createRecord).mockClear();
  vi.mocked(getCategoryDeletionPreview).mockReset();
});
afterEach(cleanup);

function renderAt(path: string) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="*" element={<BudgetDashboard account={{ id: 1, email: "test@example.com", preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" }, created_at: "2026-09-26T00:00:00Z", updated_at: "2026-09-26T00:00:00Z" }} onAccountChange={vi.fn()} onSignedOut={vi.fn()} />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("BudgetDashboard sections", () => {
  it("asks before logging out with an unsaved transaction", async () => {
    renderAt("/records"); fireEvent.click(await screen.findByRole("button", { name: "Add transaction" })); fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1," } });
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Log out" })); expect(await screen.findByRole("alertdialog", { name: "Discard draft and log out?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" })); expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("1,");
  });
  it("keeps accessible names on primary navigation links", () => {
    renderAt("/settings");
    expect(screen.getByRole("link", { name: "Overview" }).getAttribute("aria-label")).toBe("Overview");
    expect(screen.getByRole("link", { name: "Transactions" }).getAttribute("aria-label")).toBe("Transactions");
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("aria-label")).toBe("Settings");
  });
  it("shows records without category management or account settings", async () => {
    renderAt("/records");
    expect(await screen.findByRole("heading", { name: "No transactions yet", level: 1 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Category tree" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Account" })).toBeNull();
  });

  it("shows categories without record entry", async () => {
    renderAt("/categories");
    expect(await screen.findByRole("button", { name: "New category" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "New transaction" })).toBeNull();
  });

  it("shows analytics only on the dashboard", async () => {
    renderAt("/dashboard");
    expect(await screen.findByRole("heading", { name: "Income and expenses" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Category tree" })).toBeNull();
  });

  it("shows account settings alone", () => {
    renderAt("/settings");
    expect(screen.getByRole("heading", { name: "Account" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "New transaction" })).toBeNull();
  });

  it("clears an expense parent when switching to income categories", async () => {
    vi.mocked(listCategories).mockImplementation(async (type) => type === "expense"
      ? [{ id: 11, name: "Food", parent_id: null, record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }] : []);
    renderAt("/categories");
    expect(await screen.findByText("Food")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    expect(await screen.findByText("No categories yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expenses" }));
    expect(await screen.findByText("Food")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New category" }));
    fireEvent.change(screen.getByLabelText("Parent category"), { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Salary" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));

    await waitFor(() => expect(createCategory).toHaveBeenCalledWith({ name: "Salary", parent_id: null, record_type: "income" }));
  });

  it("keeps the amount, date, and description draft when switching record type", async () => {
    renderAt("/records");
    fireEvent.click(await screen.findByRole("button", { name: "Add transaction" }));
    await screen.findByRole("heading", { name: "New transaction" });
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "12.34" } });
    fireEvent.click(screen.getByRole("button", { name: /^Transaction date:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Enter date manually" }));
    fireEvent.change(screen.getByLabelText("Transaction date"), { target: { value: "08.09.2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Draft note" } });

    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await screen.findByRole("heading", { name: "New transaction" });
    expect((screen.getByRole("textbox", { name: "Amount" }) as HTMLInputElement).value).toBe("12.34");
    expect(screen.getByRole("button", { name: "Transaction date: 08.09.2026" })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Description" }) as HTMLInputElement).value).toBe("Draft note");

    fireEvent.click(screen.getByRole("button", { name: "Expense" }));
    await screen.findByRole("heading", { name: "New transaction" });
    expect((screen.getByRole("textbox", { name: "Amount" }) as HTMLInputElement).value).toBe("12.34");
    expect((screen.getByRole("textbox", { name: "Description" }) as HTMLInputElement).value).toBe("Draft note");
  });

  it("returns to the journal after a successful save", async () => {
    vi.mocked(listCategories).mockResolvedValue([{ id: 11, name: "Food", parent_id: null, record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }]);
    vi.mocked(createRecord).mockResolvedValueOnce({
      id: 1,
      category: { id: 11, name: "Food" },
      occurred_on: "2026-09-26",
      amount: "12.34", currency: "USD", record_type: "expense", etag: "\"1\"", conversion: { source_currency: "USD", source_amount: "12.34", source_precision: 2, target_currency: "USD", rate: "1", requested_date: "2026-09-26", effective_date: "2026-09-26", source: "identity", converted_amount: "12.34" },
      description: "Lunch",
      created_at: "2026-09-26T00:00:00Z",
      updated_at: "2026-09-26T00:00:00Z",
    });
    renderAt("/records");
    fireEvent.click(await screen.findByRole("button", { name: "Add transaction" }));
    await screen.findByRole("heading", { name: "New transaction" });
    fireEvent.click(screen.getByRole("button", { name: /^Category:/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Food" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "12.34" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Lunch" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(createRecord).toHaveBeenCalled());
    expect(vi.mocked(createRecord).mock.calls[0][0]).toEqual(expect.objectContaining({ category_id: 11, amount: "12.34", currency: "USD", description: "Lunch" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "No transactions yet", level: 1 })).toBeTruthy());
    expect(screen.queryByRole("textbox", { name: "Amount" })).toBeNull();
  });

  it("keeps an unfinished category name when switching record type", async () => {
    renderAt("/categories");
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Planned category" } });
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Planned category");
    fireEvent.click(screen.getByRole("button", { name: "Expenses" }));
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Planned category");
  });

  it("clears the selected expense category before entering an income record", async () => {
    vi.mocked(listCategories).mockImplementation(async (type) => type === "expense"
      ? [{ id: 11, name: "Food", parent_id: null, record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }]
      : [{ id: 22, name: "Salary", parent_id: null, record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }]);
    renderAt("/records");
    fireEvent.click(await screen.findByRole("button", { name: "Add transaction" }));
    await screen.findByRole("heading", { name: "New transaction" });
    fireEvent.click(screen.getByRole("button", { name: /^Category:/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Food" }));

    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await screen.findByRole("heading", { name: "New transaction" });
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "12.34" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(await screen.findByText("Check the category, amount, and date.")).toBeTruthy();
    expect(createRecord).not.toHaveBeenCalled();
  });

  it("ignores a deletion preview from the previously selected record type", async () => {
    vi.mocked(listCategories).mockImplementation(async (type) => type === "expense"
      ? [{ id: 11, name: "Food", parent_id: null, record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }]
      : [{ id: 22, name: "Salary", parent_id: null, record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }]);
    let resolvePreview: (preview: { category_count: number; record_count: number; snapshot: string }) => void = () => {};
    vi.mocked(getCategoryDeletionPreview).mockImplementation(() => new Promise((resolve) => { resolvePreview = resolve; }));
    renderAt("/categories");
    await screen.findByText("Food");
    fireEvent.click(screen.getByRole("button", { name: "Actions for Food" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await screen.findByText("Salary");
    await act(async () => { resolvePreview({ category_count: 1, record_count: 1, snapshot: "a".repeat(64) }); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
