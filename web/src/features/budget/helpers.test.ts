import { describe, expect, it, vi } from "vitest";

import type { Category } from "../../api/client";
import { flattenCategories, maxCategoryLevel, todayLocal } from "./helpers";

describe("budget helpers", () => {
  it("flattens a category tree and retains its depth", () => {
    const categories: Category[] = [{ id: 1, parent_id: null, name: "Root", record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [{ id: 2, parent_id: 1, name: "Child", record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }] }];
    expect(flattenCategories(categories).map(({ category, depth }) => [category.name, depth])).toEqual([["Root", 0], ["Child", 1]]);
  });

  it("offers levels up to the deepest child, including trees without categories", () => {
    const categories: Category[] = [
      { id: 1, parent_id: null, name: "Food", record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [
        { id: 2, parent_id: 1, name: "Groceries", record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [
          { id: 3, parent_id: 2, name: "Produce", record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] },
        ] },
      ] },
      { id: 4, parent_id: null, name: "Housing", record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] },
    ];
    expect(maxCategoryLevel(categories)).toBe(3);
    expect(maxCategoryLevel([{ id: 4, parent_id: null, name: "Housing", record_type: "expense", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", etag: "\"1\"", children: [] }])).toBe(1);
    expect(maxCategoryLevel([])).toBe(1);
  });

  it("uses the local calendar date instead of UTC", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 9, 23, 30));
    expect(todayLocal()).toBe("2026-09-09");
    vi.useRealTimers();
  });
});
