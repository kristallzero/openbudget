import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, Category } from "../../api/client";
import { categoryAnchor, CategoryManager } from "./CategoryManager";
const api = vi.hoisted(() => ({ APIError: class APIError extends Error { status = 412; }, createCategory: vi.fn(), deleteCategory: vi.fn(), getCategoryDeletionPreview: vi.fn(), getCategoryTree: vi.fn(), moveCategory: vi.fn(), updateAccount: vi.fn(), updateCategory: vi.fn() }));
vi.mock("../../api/client", () => api);
const account: Account = { id: 1, email: "test@example.com", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" } };
const category: Category = { id: 1, name: "Food", parent_id: null, children: [], record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: '"v1"' };
beforeEach(() => { api.getCategoryTree.mockResolvedValue({ items: [category], order_revision: "order-1" }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });
function renderManager(currentAccount = account) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>
    <CategoryManager categories={[]} recordType="expense" account={currentAccount} onAccountChange={vi.fn()} />
  </MemoryRouter></QueryClientProvider>);
}
async function openAction(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Actions for Food" }));
  fireEvent.click(await screen.findByRole("button", { name }));
}
describe("category management", () => {
  it("maps visual drag placement to server order in both directions", () => {
    expect(categoryAnchor("before", "asc", 4)).toEqual({ before_id: 4 });
    expect(categoryAnchor("after", "asc", 4)).toEqual({ after_id: 4 });
    expect(categoryAnchor("before", "desc", 4)).toEqual({ after_id: 4 });
    expect(categoryAnchor("after", "desc", 4)).toEqual({ before_id: 4 });
  });
  it("disables dragging when sorted by name", async () => {
    renderManager({ ...account, preferences: { ...account.preferences, category_sort: "name" } });
    const tree = await screen.findByRole("treegrid", { name: "Categories" });
    expect(tree.hasAttribute("data-allows-dragging")).toBe(false);
  });
  it("renders nested categories and excludes the branch from its parent options", async () => {
    const child: Category = { ...category, id: 2, name: "Groceries", parent_id: 1 };
    api.getCategoryTree.mockResolvedValue({ items: [{ ...category, children: [child] }], order_revision: "order-1" });
    renderManager();
    expect(await screen.findByText("Groceries")).toBeTruthy();
    await openAction("Move branch");
    const options = Array.from((screen.getByLabelText("Parent category") as HTMLSelectElement).options).map((option) => option.textContent);
    expect(options).not.toContain("Groceries");
  });
  it("creates a category with the chosen type and parent", async () => {
    api.createCategory.mockResolvedValue(category); renderManager();
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Coffee" } });
    fireEvent.change(screen.getByLabelText("Parent category"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));
    await waitFor(() => expect(api.createCategory).toHaveBeenCalledWith({ name: "Coffee", record_type: "expense", parent_id: 1 }));
  });
  it("moves a branch to root with its order revision", async () => {
    api.moveCategory.mockResolvedValue({ category, order_revision: "order-2" }); renderManager();
    await openAction("Move branch");
    fireEvent.click(screen.getByRole("button", { name: "Move category" }));
    await waitFor(() => expect(api.moveCategory).toHaveBeenCalledWith(category, { parent_id: null, order_revision: "order-1" }));
  });
  it("keeps a name draft after a conflict", async () => {
    api.updateCategory.mockRejectedValue(new api.APIError("stale")); renderManager();
    await openAction("Edit");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findByRole("alert")).textContent).toContain("tree changed");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Draft");
    api.getCategoryTree.mockResolvedValue({ items: [{ ...category, etag: '"v2"' }], order_revision: "order-2" });
    api.updateCategory.mockResolvedValue(category);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(api.getCategoryTree).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Draft");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateCategory).toHaveBeenLastCalledWith(expect.objectContaining({ etag: '"v2"' }), "Draft"));
  });
  it("requires a preview before deleting the branch", async () => {
    api.getCategoryDeletionPreview.mockResolvedValue({ category_count: 2, record_count: 3, snapshot: "snapshot" }); api.deleteCategory.mockResolvedValue(undefined); renderManager();
    await openAction("Delete…");
    expect(await screen.findByText(/Categories to delete: 2.*Transactions to delete: 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete branch and transactions" }));
    await waitFor(() => expect(api.deleteCategory).toHaveBeenCalledWith(1, expect.objectContaining({ record_count: 3 }), '"v1"'));
  });
});
