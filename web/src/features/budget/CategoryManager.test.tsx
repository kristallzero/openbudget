import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { APIError } from "../../api/client";
import { CategoryManager } from "./CategoryManager";
import type { Category } from "../../api/client";

const createCategory = vi.hoisted(() => vi.fn().mockResolvedValue({ id: 1, name: "Food", parent_id: null, children: [] }));
const getCategoryDeletionPreview = vi.hoisted(() => vi.fn());
const deleteCategory = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../api/client")>()), createCategory, getCategoryDeletionPreview, deleteCategory }));

afterEach(() => {
  cleanup();
  createCategory.mockClear();
  getCategoryDeletionPreview.mockReset();
  deleteCategory.mockReset();
});

function renderManager(categories: Category[] = []) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><CategoryManager categories={categories} recordType="expense" /></QueryClientProvider>);
}

describe("CategoryManager", () => {
  it("creates a root category when no parent is selected", async () => {
    const { container } = renderManager();
    fireEvent.change(screen.getByRole("textbox", { name: "New category" }), { target: { value: "Food" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));

    await waitFor(() => expect(createCategory).toHaveBeenCalledWith({ name: "Food", parent_id: null, record_type: "expense" }));
    const name = screen.getByRole("textbox", { name: "New category" }) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe(""));
    expect(container.querySelector(`label[for="${name.id}"]`)?.getAttribute("data-shrink")).toBe("false");
  });

  it("keeps the parent selected when creating another subcategory", async () => {
    const { container } = renderManager([{ id: 1, name: "Food", parent_id: null, children: [] }]);
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Parent category (optional)" }));
    fireEvent.click(screen.getByRole("option", { name: "Food" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New category" }), { target: { value: "Groceries" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));

    await waitFor(() => expect(createCategory).toHaveBeenCalledWith({ name: "Groceries", parent_id: 1, record_type: "expense" }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "New category" }) as HTMLInputElement).value).toBe(""));
    expect((container.querySelector('input[name="parent_id"]') as HTMLInputElement).value).toBe("1");
    fireEvent.change(screen.getByRole("textbox", { name: "New category" }), { target: { value: "Dining" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    await waitFor(() => expect(createCategory).toHaveBeenCalledTimes(2));
    expect(createCategory).toHaveBeenLastCalledWith({ name: "Dining", parent_id: 1, record_type: "expense" });
  });

  it("shows a name error without submitting an empty category", async () => {
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));

    expect(await screen.findByText("Enter a category name.")).toBeTruthy();
    expect(createCategory).not.toHaveBeenCalled();
  });

  it("shows record and subcategory counts before deleting and can cancel", async () => {
    getCategoryDeletionPreview.mockResolvedValueOnce({ category_count: 2, record_count: 3, snapshot: "a".repeat(64) });
    renderManager([{ id: 1, name: "Food", parent_id: null, children: [{ id: 2, name: "Groceries", parent_id: 1, children: [] }] }]);
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/3 records/)).toBeTruthy();
    expect(within(dialog).getByText(/1 subcategory/)).toBeTruthy();
    expect(deleteCategory).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteCategory).not.toHaveBeenCalled();
  });

  it("deletes the selected branch only after confirmation", async () => {
    getCategoryDeletionPreview.mockResolvedValueOnce({ category_count: 2, record_count: 3, snapshot: "a".repeat(64) });
    deleteCategory.mockResolvedValueOnce(undefined);
    renderManager([{ id: 1, name: "Food", parent_id: null, children: [{ id: 2, name: "Groceries", parent_id: 1, children: [] }] }]);
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete category and records" }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith(1, { category_count: 2, record_count: 3, snapshot: "a".repeat(64) }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("requires another confirmation if the record count changes", async () => {
    getCategoryDeletionPreview
      .mockResolvedValueOnce({ category_count: 1, record_count: 2, snapshot: "a".repeat(64) })
      .mockResolvedValueOnce({ category_count: 1, record_count: 3, snapshot: "b".repeat(64) });
    deleteCategory.mockRejectedValueOnce(new APIError("Category contents changed. Review the updated deletion count and confirm again.", 409, "CONFLICT"));
    renderManager([{ id: 1, name: "Food", parent_id: null, children: [] }]);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete category and records" }));

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByText(/3 records/)).toBeTruthy());
    expect(within(dialog).getByText(/contents changed/)).toBeTruthy();
    expect(deleteCategory).toHaveBeenCalledTimes(1);
  });
});
