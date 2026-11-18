import { describe, expect, it } from "vitest";
import { formatDateTime } from "./date";
import type { Account } from "../api/client";
const preferences: Account["preferences"] = { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "Europe/Istanbul", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" };
describe("date and time formatting", () => {
  it("formats the instant in the selected timezone and date format", () => {
    expect(formatDateTime("2026-01-01T23:30:00Z", preferences)).toBe("02.01.2026 02:30");
    expect(formatDateTime("2026-01-01T23:30:00Z", { ...preferences, date_format: "MM/DD/YYYY" })).toBe("01/02/2026 02:30");
  });
  it("falls back to UTC for an invalid stored timezone", () => {
    expect(formatDateTime("2026-01-01T23:30:00Z", { ...preferences, timezone: "invalid" })).toBe("01.01.2026 23:30");
  });
});
