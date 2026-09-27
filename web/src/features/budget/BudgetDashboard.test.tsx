import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCategory, createRecord, getBreakdown, getCategoryDeletionPreview, listCategories } from "../../api/client";
import { BudgetDashboard } from "./BudgetDashboard";

vi.mock("../../api/client", () => ({
  listCategories: vi.fn().mockResolvedValue([]),
  listRecords: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
  getBreakdown: vi.fn().mockResolvedValue({ total: 0, items: [] }),
  getTimeSeries: vi.fn().mockResolvedValue({ interval: "month", items: [] }),
  logout: vi.fn(),
  createCategory: vi.fn(),
  getCategoryDeletionPreview: vi.fn(),
  deleteCategory: vi.fn(),
  createRecord: vi.fn(),
  deleteRecord: vi.fn(),
  updateAccount: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(listCategories).mockReset();
  vi.mocked(listCategories).mockResolvedValue([]);
  vi.mocked(getBreakdown).mockReset();
  vi.mocked(getBreakdown).mockResolvedValue({ total: 0, items: [] });
  vi.mocked(createRecord).mockClear();
  vi.mocked(getCategoryDeletionPreview).mockReset();
});
afterEach(cleanup);

function renderAt(path: string) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="*" element={<BudgetDashboard account={{ id: 1, email: "test@example.com", created_at: "2026-09-26T00:00:00Z", updated_at: "2026-09-26T00:00:00Z" }} onAccountChange={vi.fn()} onSignedOut={vi.fn()} />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("BudgetDashboard sections", () => {
  it("shows records without category management or account settings", async () => {
    renderAt("/records");
    expect(await screen.findByRole("heading", { name: "Add record" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Category tree" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Account settings" })).toBeNull();
  });

  it("shows categories without record entry", async () => {
    renderAt("/categories");
    expect(await screen.findByRole("heading", { name: "Category tree" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add record" })).toBeNull();
  });

  it("shows analytics only on the dashboard", async () => {
    renderAt("/dashboard");
    expect(await screen.findByRole("heading", { name: "Monthly activity" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Category tree" })).toBeNull();
  });

  it("offers the tree's levels and loads the selected category breakdown", async () => {
    vi.mocked(listCategories).mockResolvedValue([
      { id: 1, parent_id: null, name: "Food", children: [
        { id: 2, parent_id: 1, name: "Groceries", children: [
          { id: 3, parent_id: 2, name: "Produce", children: [] },
        ] },
      ] },
      { id: 4, parent_id: null, name: "Housing", children: [] },
    ]);
    vi.mocked(getBreakdown).mockImplementation(async (_type, level) => ({
      total: 100,
      items: level === 3
        ? [
          { category: { id: 3, name: "Produce" }, amount: 60, percentage: 60 },
          { category: { id: 4, name: "Housing" }, amount: 40, percentage: 40 },
        ]
        : [{ category: { id: 1, name: "Food" }, amount: 100, percentage: 100 }],
    }));

    renderAt("/dashboard");
    expect(await screen.findByRole("img", { name: /Food 100\.0%/ })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Category level" }));
    expect(screen.getByRole("option", { name: "1" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "2" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "3" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "4" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "3" }));

    expect(await screen.findByRole("img", { name: /Produce 60\.0%, Housing 40\.0%/ })).toBeTruthy();
    expect(getBreakdown).toHaveBeenCalledWith("expense", 3);
  });

  it("shows account settings alone", () => {
    renderAt("/settings");
    expect(screen.getByRole("heading", { name: "Account settings" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add record" })).toBeNull();
  });

  it("clears an expense parent when switching to income categories", async () => {
    vi.mocked(listCategories).mockImplementation(async (type) => type === "expense"
      ? [{ id: 11, name: "Food", parent_id: null, children: [] }] : []);
    renderAt("/categories");
    expect(await screen.findByText("Food")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    expect(await screen.findByText("No categories yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expenses" }));
    expect(await screen.findByText("Food")).toBeTruthy();

    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Parent category (optional)" }));
    fireEvent.click(screen.getByRole("option", { name: "Food" }));
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    expect(await screen.findByText("No categories yet.")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "New category" }), { target: { value: "Salary" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));

    await waitFor(() => expect(createCategory).toHaveBeenCalledWith({ name: "Salary", parent_id: null, record_type: "income" }));
  });

  it("keeps the amount, date, and description draft when switching record type", async () => {
    renderAt("/records");
    await screen.findByRole("heading", { name: "Recent expense" });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Amount" }), { target: { value: "12.34" } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-09-08" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Draft note" } });

    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await screen.findByRole("heading", { name: "Recent income" });
    expect((screen.getByRole("spinbutton", { name: "Amount" }) as HTMLInputElement).value).toBe("12.34");
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-09-08");
    expect((screen.getByRole("textbox", { name: "Description" }) as HTMLInputElement).value).toBe("Draft note");

    fireEvent.click(screen.getByRole("button", { name: "Expenses" }));
    await screen.findByRole("heading", { name: "Recent expense" });
    expect((screen.getByRole("spinbutton", { name: "Amount" }) as HTMLInputElement).value).toBe("12.34");
    expect((screen.getByRole("textbox", { name: "Description" }) as HTMLInputElement).value).toBe("Draft note");
  });

  it("keeps the category selected and clears other record inputs after a successful save", async () => {
    vi.mocked(listCategories).mockResolvedValue([{ id: 11, name: "Food", parent_id: null, children: [] }]);
    vi.mocked(createRecord).mockResolvedValueOnce({
      id: 1,
      category: { id: 11, name: "Food" },
      occurred_on: "2026-09-26",
      amount: 12.34,
      description: "Lunch",
      created_at: "2026-09-26T00:00:00Z",
      updated_at: "2026-09-26T00:00:00Z",
    });
    const { container } = renderAt("/records");
    await screen.findByRole("heading", { name: "Recent expense" });
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Category" }));
    fireEvent.click(screen.getByRole("option", { name: "Food" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Amount" }), { target: { value: "12.34" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Lunch" } });
    fireEvent.click(screen.getByRole("button", { name: "Save record" }));

    await waitFor(() => expect(createRecord).toHaveBeenCalled());
    expect(vi.mocked(createRecord).mock.calls[0][0]).toEqual(expect.objectContaining({ category_id: 11, amount: 12.34, description: "Lunch" }));
    await waitFor(() => expect((screen.getByRole("spinbutton", { name: "Amount" }) as HTMLInputElement).value).toBe(""));
    const description = screen.getByRole("textbox", { name: "Description" }) as HTMLInputElement;
    expect(description.value).toBe("");
    expect(container.querySelector(`label[for="${description.id}"]`)?.getAttribute("data-shrink")).toBe("false");
    expect((container.querySelector('input[name="category_id"]') as HTMLInputElement).value).toBe("11");
    fireEvent.change(screen.getByRole("spinbutton", { name: "Amount" }), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save record" }));
    await waitFor(() => expect(createRecord).toHaveBeenCalledTimes(2));
    expect(vi.mocked(createRecord).mock.calls[1][0]).toEqual(expect.objectContaining({ category_id: 11, amount: 5 }));
  });

  it("keeps an unfinished category name when switching record type", async () => {
    renderAt("/categories");
    await screen.findByRole("heading", { name: "Category tree" });
    fireEvent.change(screen.getByRole("textbox", { name: "New category" }), { target: { value: "Planned category" } });

    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await screen.findByRole("heading", { name: "Category tree" });
    expect((screen.getByRole("textbox", { name: "New category" }) as HTMLInputElement).value).toBe("Planned category");

    fireEvent.click(screen.getByRole("button", { name: "Expenses" }));
    await screen.findByRole("heading", { name: "Category tree" });
    expect((screen.getByRole("textbox", { name: "New category" }) as HTMLInputElement).value).toBe("Planned category");
  });

  it("clears the selected expense category before entering an income record", async () => {
    vi.mocked(listCategories).mockImplementation(async (type) => type === "expense"
      ? [{ id: 11, name: "Food", parent_id: null, children: [] }]
      : [{ id: 22, name: "Salary", parent_id: null, children: [] }]);
    renderAt("/records");
    await screen.findByRole("heading", { name: "Recent expense" });
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Category" }));
    fireEvent.click(screen.getByRole("option", { name: "Food" }));

    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await screen.findByRole("heading", { name: "Recent income" });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Amount" }), { target: { value: "12.34" } });
    fireEvent.click(screen.getByRole("button", { name: "Save record" }));

    expect(await screen.findByText("Choose a category.")).toBeTruthy();
    expect(createRecord).not.toHaveBeenCalled();
  });

  it("ignores a deletion preview from the previously selected record type", async () => {
    vi.mocked(listCategories).mockImplementation(async (type) => type === "expense"
      ? [{ id: 11, name: "Food", parent_id: null, children: [] }]
      : [{ id: 22, name: "Salary", parent_id: null, children: [] }]);
    let resolvePreview: (preview: { category_count: number; record_count: number; snapshot: string }) => void = () => {};
    vi.mocked(getCategoryDeletionPreview).mockImplementation(() => new Promise((resolve) => { resolvePreview = resolve; }));
    renderAt("/categories");
    await screen.findByText("Food");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    await screen.findByText("Salary");
    await act(async () => { resolvePreview({ category_count: 1, record_count: 1, snapshot: "a".repeat(64) }); });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
