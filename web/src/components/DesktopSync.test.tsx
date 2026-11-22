import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { DesktopStatus } from "../api/desktop";
import { DesktopSyncStatus, useDesktopStatus } from "./DesktopSync";
import { DesktopMergeReview } from "./DesktopMerge";

afterEach(() => { cleanup(); delete window.openbudgetDesktop; });

test("requires explicit confirmation to drop an offline change and its dependents", async () => {
  const resolve = vi.fn(async () => {});
  const status: DesktopStatus = {
    state: "conflict",
    pending: 2,
    conflicts: [{
      id: "change",
      method: "PATCH",
      path: "/records/1",
      reason: "PRECONDITION_FAILED",
      blocked: 1,
      local: { description: "Queued edit" },
      server: { description: "Second client's edit" },
    }],
  };
  window.openbudgetDesktop = {
    defaultServer: "http://localhost:8088",
    request: vi.fn(),
    status: async () => status,
    sync: vi.fn(),
    resolve,
    onStatus: () => () => {},
  };

  render(<DesktopSyncStatus status={status} language="en" />);
  fireEvent.click(screen.getByRole("button", { name: "Synchronization: Review changes" }));
  expect(await screen.findByText("Queued edit")).toBeTruthy();
  expect(screen.getByText("Second client's edit")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep server version" }));
  expect(screen.getByText(/1 dependent changes/)).toBeTruthy();
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Discard local change" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("change", "discard"));
});

test("a move conflict shows the local and server positions", async () => {
  const status: DesktopStatus = {
    state: "conflict", pending: 1,
    conflicts: [{
      id: "move", method: "POST", path: "/records/1/move", reason: "PRECONDITION_FAILED",
      local: { description: "Shared transaction", position: "3" },
      server: { description: "Shared transaction", position: "1" },
    }],
  };
  window.openbudgetDesktop = {
    defaultServer: "http://localhost:8088", request: vi.fn(), status: async () => status,
    sync: vi.fn(), resolve: vi.fn(), onStatus: () => () => {},
  };
  render(<DesktopSyncStatus status={status} language="en" />);
  fireEvent.click(screen.getByRole("button", { name: "Synchronization: Review changes" }));
  expect(await screen.findByRole("heading", { name: "Move transaction" })).toBeTruthy();
  expect(screen.getByText("Shared transaction · Position 3")).toBeTruthy();
  expect(screen.getByText("Shared transaction · Position 1")).toBeTruthy();
});

test("subscribes to offline status, ignores an older initial read, and retries on reconnection", async () => {
  const offline: DesktopStatus = { state: "offline", pending: 1, conflicts: [], ready: true };
  let push!: (value: DesktopStatus) => void;
  let initial!: (value: DesktopStatus) => void;
  const sync = vi.fn().mockResolvedValue(undefined);
  const unsubscribe = vi.fn();
  window.openbudgetDesktop = {
    defaultServer: "http://localhost:8088", request: vi.fn(), resolve: vi.fn(), sync,
    onStatus(listener) { push = listener; return unsubscribe; },
    status: () => new Promise((done) => { initial = done; }),
  };
  function ConnectedStatus() {
    const status = useDesktopStatus();
    return <DesktopSyncStatus status={status} language="en" />;
  }
  const view = render(<ConnectedStatus />);
  await act(async () => {
    push(offline);
    initial({ state: "online", pending: 0, conflicts: [] });
  });
  fireEvent.click(screen.getByRole("button", { name: "Synchronization: Offline" }));
  expect(screen.getByText(/Supported changes are saved/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
  await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  window.dispatchEvent(new Event("online"));
  expect(sync).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(unsubscribe).toHaveBeenCalled();
});

test("rechecks a stale guest-merge preview and keeps duplicates without explicit grouping", async () => {
  const local = { id: -1, amount: "3.00", currency: "USD", occurred_on: "2026-01-01", description: "Coffee", category: { name: "Food" } };
  const preview = { token: "first", count: 1, categoryCount: 1, duplicates: [{ local, matches: [{ ...local, id: 1 }] }] };
  const mergePreview = vi.fn().mockResolvedValueOnce(preview).mockResolvedValue({ ...preview, token: "second" });
  const merge = vi.fn().mockRejectedValueOnce(new Error("Preview changed.")).mockResolvedValue(undefined);
  window.openbudgetDesktop = {
    defaultServer: "http://localhost:8088", request: vi.fn(), resolve: vi.fn(),
    status: vi.fn(), sync: vi.fn(), onStatus: vi.fn(), mergePreview, merge,
  };
  render(<DesktopMergeReview language="en" />);
  expect(screen.getByText("Preparing preview…")).toBeTruthy();
  const duplicate = await screen.findByRole("checkbox", { name: "Treat as one transaction" });
  fireEvent.click(duplicate);
  fireEvent.click(duplicate);
  fireEvent.click(duplicate);
  fireEvent.click(screen.getByRole("button", { name: "Merge budgets" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Preview changed.");
  expect(merge).toHaveBeenCalledWith({ mode: "merge", token: "first", oneRecord: [-1] });
  fireEvent.click(screen.getByRole("button", { name: "Keep separate" }));
  await waitFor(() => expect(merge).toHaveBeenLastCalledWith({ mode: "separate", token: "second", oneRecord: [] }));
});

test("retains a local conflict after a failed resolution", async () => {
  const status: DesktopStatus = {
    state: "conflict", pending: 1,
    conflicts: [{
      id: "preferences", method: "PATCH", path: "/account", reason: "PRECONDITION_FAILED", canKeepLocal: true,
      local: { preferences: { date_format: "DD.MM.YYYY", theme: "dark" } }, server: { preferences: { theme: "light" } },
    }],
  };
  const resolve = vi.fn().mockRejectedValue(new Error("lost connection"));
  window.openbudgetDesktop = {
    defaultServer: "http://localhost:8088", request: vi.fn(), status: async () => status,
    sync: vi.fn(), resolve, onStatus: vi.fn(),
  };
  render(<DesktopSyncStatus status={status} language="en" />);
  fireEvent.click(screen.getByRole("button", { name: "Synchronization: Review changes" }));
  expect(await screen.findByText("dark · DD.MM.YYYY")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use local changes" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use local changes" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
  expect(await screen.findByText(/still saved locally/)).toBeTruthy();
  expect(screen.getByText("dark · DD.MM.YYYY")).toBeTruthy();
});
