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

export function todayLocal(): string {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
