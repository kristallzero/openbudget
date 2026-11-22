import { listRecords } from "../../api/client";
import type { RecordFilters } from "../../api/client";

export type JournalPosition = {
  scope: string;
  cursor?: string;
  previous: (string | null)[];
  anchor?: number;
  scroll: number;
};

export function readJournalPosition(key: string, scope: string): JournalPosition {
  try {
    const saved: JournalPosition = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (saved?.scope === scope && Number.isFinite(saved.scroll)
        && (saved.cursor === undefined || typeof saved.cursor === "string")
        && Array.isArray(saved.previous) && saved.previous.every((entry) => entry === null || typeof entry === "string")) return saved;
  } catch { /* A new tab or an unavailable store opens on the first page. */ }
  return { scope, previous: [], scroll: 0 };
}

export function storeJournalPosition(key: string, position: JournalPosition) {
  try { sessionStorage.setItem(key, JSON.stringify(position)); }
  catch { /* The current page remains usable without storage. */ }
}

export async function findJournalPage(filters: RecordFilters, id: number, signal: AbortSignal) {
  const { cursor: _cursor, ...criteria } = filters;
  const previous: (string | null)[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  while (!signal.aborted) {
    const query = { ...criteria, ...(cursor ? { cursor } : {}) };
    const page = await listRecords(query, signal);
    if (signal.aborted) return;
    if (page.items.some((record) => record.id === id)) return { page, cursor, previous, query };
    if (!page.next_cursor || seen.has(page.next_cursor)) return;
    seen.add(page.next_cursor);
    previous.push(cursor ?? null);
    cursor = page.next_cursor;
  }
}
