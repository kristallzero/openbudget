import type { Account } from "../api/client";

export function formatDateTime(value: string, preferences: Account["preferences"]): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  let formatter: Intl.DateTimeFormat;
  try { formatter = new Intl.DateTimeFormat("en-US", { timeZone: preferences.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); }
  catch { formatter = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); }
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const formattedDate = preferences.date_format === "MM/DD/YYYY" ? `${parts.month}/${parts.day}/${parts.year}` : preferences.date_format === "YYYY-MM-DD" ? `${parts.year}-${parts.month}-${parts.day}` : `${parts.day}.${parts.month}.${parts.year}`;
  return `${formattedDate} ${parts.hour}:${parts.minute}`;
}
