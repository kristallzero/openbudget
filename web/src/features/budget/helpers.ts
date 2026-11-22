import type { Category } from "../../api/client";

export type CategoryOption = { category: Category; depth: number };

export function flattenCategories(nodes: Category[], depth = 0): CategoryOption[] {
  return nodes.flatMap((category) => [
    { category, depth },
    ...flattenCategories(category.children ?? [], depth + 1),
  ]);
}

export function maxCategoryLevel(nodes: Category[]): number {
  return Math.max(1, ...flattenCategories(nodes).map(({ depth }) => depth + 1));
}

export function formatMoney(value: number): string {
  return new Intl.NumberFormat(undefined, {
    style: "decimal",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function todayLocal(timezone?: string, today = new Date()): string {
  const format = (timeZone?: string) => {
    const pieces = new Intl.DateTimeFormat("en", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(today);
    return ["year", "month", "day"].map((part) => pieces.find(({ type }) => type === part)?.value).join("-");
  };
  try { return format(timezone); }
  catch { return format("UTC"); }
}
