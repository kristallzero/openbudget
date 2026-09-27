import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { Breakdown, TimeSeries } from "../../api/client";
import { AnalyticsPanel } from "./AnalyticsPanel";

const emptySeries: TimeSeries = { interval: "month", items: [] };

afterEach(cleanup);

describe("Category breakdown chart", () => {
  it("shows a pie chart with an accessible summary for recorded categories", () => {
    const breakdown: Breakdown = {
      total: 100,
      items: [
        { category: { id: 1, name: "Food" }, amount: 75, percentage: 75 },
        { category: { id: 2, name: "Travel" }, amount: 25, percentage: 25 },
      ],
    };

    render(<AnalyticsPanel breakdown={breakdown} series={emptySeries} />);

    expect(screen.getByRole("img", { name: "Category breakdown pie chart: Food 75.0%, Travel 25.0%" })).toBeTruthy();
    expect(screen.getByText("Food")).toBeTruthy();
    expect(screen.getByText("Travel")).toBeTruthy();
    expect(screen.queryByText("Other")).toBeNull();
  });

  it("groups categories beyond the five largest into an Other slice", () => {
    const breakdown: Breakdown = {
      total: 100,
      items: [
        { category: { id: 1, name: "Food" }, amount: 40, percentage: 40 },
        { category: { id: 2, name: "Travel" }, amount: 20, percentage: 20 },
        { category: { id: 3, name: "Home" }, amount: 15, percentage: 15 },
        { category: { id: 4, name: "Health" }, amount: 10, percentage: 10 },
        { category: { id: 5, name: "Books" }, amount: 10, percentage: 10 },
        { category: { id: 6, name: "Cinema" }, amount: 5, percentage: 5 },
      ],
    };

    render(<AnalyticsPanel breakdown={breakdown} series={emptySeries} />);

    expect(screen.getByRole("img", { name: /Other 5\.0%/ })).toBeTruthy();
    expect(screen.getByText("Other")).toBeTruthy();
    expect(screen.queryByText("Cinema")).toBeNull();
  });

  it("does not show a pie chart without records", () => {
    render(<AnalyticsPanel breakdown={{ total: 0, items: [] }} series={emptySeries} />);

    expect(screen.getByText("No records yet.")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /Category breakdown pie chart/ })).toBeNull();
  });

  it("labels direct parent records as a separate slice below that parent", () => {
    const breakdown: Breakdown = {
      total: 100,
      items: [
        { category: { id: 1, name: "Food" }, amount: 25, percentage: 25, kind: "unassigned" },
        { category: { id: 2, name: "Groceries" }, amount: 75, percentage: 75 },
      ],
    };

    render(<AnalyticsPanel breakdown={breakdown} series={emptySeries} />);

    expect(screen.getByRole("img", { name: "Category breakdown pie chart: Groceries 75.0%, Food (no subcategory) 25.0%" })).toBeTruthy();
    expect(screen.queryByText("Food")).toBeNull();
    expect(screen.getByText("Food (no subcategory)")).toBeTruthy();
  });
});
