type DesktopMessage = {
  status: number;
  headers: [string, string][];
  body: Uint8Array | null;
};

export type DesktopConflict = {
  id: string;
  method: string;
  path: string;
  reason: string;
  blocked?: number;
  canKeepLocal?: boolean;
  local?: unknown;
  server?: unknown;
};

export type DesktopStatus = {
  state: "online" | "offline" | "syncing" | "conflict" | "signin";
  pending: number;
  conflicts: DesktopConflict[];
  ready?: boolean;
  online?: boolean;
  revision?: number;
  lastSync?: string;
  mergeRequired?: boolean;
};

type MergeRecord = { id: number; amount: string; currency: string; occurred_on: string; description: string | null; category: { name: string } };
export type ReleaseCheck = { status: "available"; version: string } | { status: "current" | "unavailable" };
export type DesktopMerge = {
  token: string;
  count: number;
  categoryCount: number;
  duplicates: { local: MergeRecord; matches: MergeRecord[] }[];
};

type DesktopBridge = {
  defaultServer: string;
  version?: string;
  checkUpdate?(manual: boolean): Promise<ReleaseCheck>;
  openRelease?(version: string): Promise<void>;
  request(request: {
    url: string;
    method: string;
    headers: [string, string][];
    body: Uint8Array | null;
  }): Promise<DesktopMessage>;
  status(): Promise<DesktopStatus>;
  sync(): Promise<unknown>;
  mergePreview?(): Promise<DesktopMerge | null>;
  merge?(choice: { token: string; mode: "merge" | "separate"; oneRecord: number[] }): Promise<unknown>;
  resolve(id: string, action: "discard" | "keep-local"): Promise<unknown>;
  onStatus(listener: (status: DesktopStatus) => void): () => void;
};

declare global {
  interface Window {
    openbudgetDesktop?: DesktopBridge;
  }
}

export function getDesktopBridge() {
  return typeof window === "undefined" ? undefined : window.openbudgetDesktop;
}

export async function requestAPI(input: Request): Promise<Response> {
  const desktop = getDesktopBridge();
  if (!desktop) return fetch(input);
  input.signal.throwIfAborted();
  const body = input.body ? new Uint8Array(await input.arrayBuffer()) : null;
  input.signal.throwIfAborted();
  const response = await desktop.request({
    url: input.url,
    method: input.method,
    headers: Array.from(input.headers),
    body,
  });
  input.signal.throwIfAborted();
  return new Response(response.body === null ? null : new Uint8Array(response.body).buffer, {
    status: response.status,
    headers: response.headers,
  });
}
