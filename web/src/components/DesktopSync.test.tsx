import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { DesktopStatus } from "../api/desktop";
import { DesktopSyncStatus } from "./DesktopSync";

afterEach(() => { delete window.openbudgetDesktop; });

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
