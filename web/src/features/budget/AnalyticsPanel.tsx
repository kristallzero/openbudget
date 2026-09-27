import { Box, MenuItem, Paper, Stack, TextField, Typography } from "@mui/material";

import type { Breakdown, TimeSeries } from "../../api/client";
import { formatMoney } from "./helpers";

const pieColors = ["#7dd3fc", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#94a3b8"];

export function AnalyticsPanel({ breakdown, series, categoryLevel = 1, maxCategoryLevel = 1, onCategoryLevelChange }: { breakdown?: Breakdown; series?: TimeSeries; categoryLevel?: number; maxCategoryLevel?: number; onCategoryLevelChange?: (level: number) => void }) {
  const seriesItems = series?.items ?? [];
  const breakdownItems = breakdown?.items ?? [];
  const maxSeries = Math.max(1, ...seriesItems.flatMap((item) => [item.income, item.expense]));
  const rankedCategories = [...breakdownItems].filter((item) => item.amount > 0).sort((left, right) => right.amount - left.amount);
  const pieTotal = rankedCategories.reduce((sum, item) => sum + item.amount, 0);
  const slices = rankedCategories.slice(0, 5).map((item, index) => ({
    key: `${item.kind ?? "category"}-${item.category.id}`,
    name: item.kind === "unassigned" ? `${item.category.name} (no subcategory)` : item.category.name,
    amount: item.amount,
    color: pieColors[index],
  }));
  if (rankedCategories.length > 5) {
    slices.push({ key: "other", name: "Other", amount: rankedCategories.slice(5).reduce((sum, item) => sum + item.amount, 0), color: pieColors[5] });
  }
  let accumulated = 0;
  const gradient = `conic-gradient(${slices.map((slice) => {
    const start = (accumulated / pieTotal) * 100;
    accumulated += slice.amount;
    return `${slice.color} ${start}% ${(accumulated / pieTotal) * 100}%`;
  }).join(", ")})`;
  const chartLabel = `Category breakdown pie chart: ${slices.map((slice) => `${slice.name} ${((slice.amount / pieTotal) * 100).toFixed(1)}%`).join(", ")}`;

  return (
    <Stack direction={{ xs: "column", md: "row" }} spacing={3}>
      <Paper sx={{ p: 3, flex: 1, minWidth: 0 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={2}>
          <Typography variant="h6">Category breakdown</Typography>
          <TextField select size="small" label="Category level" value={categoryLevel} onChange={(event) => onCategoryLevelChange?.(Number(event.target.value))} disabled={!onCategoryLevelChange || maxCategoryLevel <= 1} sx={{ minWidth: 145 }}>
            {Array.from({ length: maxCategoryLevel }, (_, index) => index + 1).map((level) => <MenuItem key={level} value={level}>{level}</MenuItem>)}
          </TextField>
        </Stack>
        <Typography variant="h4" mt={1}>{formatMoney(breakdown?.total ?? 0)}</Typography>
        {pieTotal === 0 ? <Typography color="text.secondary" mt={1}>No records yet.</Typography> : (
          <Stack direction={{ xs: "column", sm: "row" }} alignItems="center" spacing={3} mt={3}>
            <Box role="img" aria-label={chartLabel} sx={{ width: { xs: 176, md: 208 }, aspectRatio: "1", flexShrink: 0, borderRadius: "50%", background: gradient }} />
            <Stack spacing={1.25} sx={{ flex: 1, width: "100%", minWidth: 0 }}>
              {slices.map((slice) => (
                <Stack key={slice.key} direction="row" alignItems="center" spacing={1}>
                  <Box sx={{ width: 12, height: 12, flexShrink: 0, borderRadius: "50%", bgcolor: slice.color }} />
                  <Typography sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{slice.name}</Typography>
                  <Typography sx={{ flexShrink: 0 }}>{((slice.amount / pieTotal) * 100).toFixed(1)}%</Typography>
                </Stack>
              ))}
            </Stack>
          </Stack>
        )}
      </Paper>
      <Paper sx={{ p: 3, flex: 1, minWidth: 0 }}>
        <Typography variant="h6">Monthly activity</Typography>
        <Stack direction="row" spacing={2} mt={1}>
          <Typography variant="caption" color="success.main">● Income</Typography>
          <Typography variant="caption" color="error.main">● Expenses</Typography>
        </Stack>
        <Stack spacing={1} mt={2}>
          {seriesItems.slice(-6).map((item) => (
            <Stack key={item.period_start} direction="row" spacing={1} alignItems="center">
              <Typography variant="caption" sx={{ width: 76, flexShrink: 0 }}>{item.period_start}</Typography>
              <Stack spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
                <Box title={`Income ${formatMoney(item.income)}`} sx={{ height: 8, width: `${Math.max(3, (item.income / maxSeries) * 100)}%`, bgcolor: "success.main", borderRadius: 1 }} />
                <Box title={`Expense ${formatMoney(item.expense)}`} sx={{ height: 8, width: `${Math.max(3, (item.expense / maxSeries) * 100)}%`, bgcolor: "error.main", borderRadius: 1 }} />
              </Stack>
            </Stack>
          ))}
        </Stack>
      </Paper>
    </Stack>
  );
}
