import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UpdateConfirmation, UpdateNotice, UpdateSettings, useApplicationUpdate } from "./UpdateNotice";

afterEach(() => { cleanup(); localStorage.clear(); delete window.openbudgetDesktop; vi.unstubAllGlobals(); vi.useRealTimers(); });

function TestUpdates({ language = "en", isBusy, onReload, settings }: {
  language?: "en" | "ru";
  isBusy?: boolean;
  onReload?: () => void;
  settings?: boolean;
}) {
  const update = useApplicationUpdate(onReload);
  const props = { update, language, isBusy };
  return <>
    <UpdateNotice {...props} />
    {settings && <UpdateSettings {...props} />}
    <UpdateConfirmation {...props} />
  </>;
}
const manifest = (build_id: string) => ({ ok: true, json: async () => ({ version: "0.1.0-dev", build_id }) });

describe("deliberate web updates", () => {
  it("requires an explicit discard decision and can return to the draft", async () => {
    const reload = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(manifest("new-build")));
    render(<TestUpdates language="en" onReload={reload} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    fireEvent.click(screen.getByRole("button", { name: "Reload without saving" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps pending mutations safe and localizes the notice", async () => {
    const reload = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(manifest("new-build")));
    const view = render(<TestUpdates language="ru" isBusy onReload={reload} />);
    const button = await screen.findByRole("button", { name: "Перезагрузить" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<TestUpdates language="ru" onReload={reload} />);
    fireEvent.click(button);
    view.rerender(<TestUpdates language="ru" isBusy onReload={reload} />);
    fireEvent.click(screen.getByRole("button", { name: "Перезагрузить без сохранения" }));
    expect(reload).not.toHaveBeenCalled();
  });

  it("ignores matching builds, malformed responses and offline failures", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(manifest("development")).mockResolvedValueOnce({ ok: true, json: async () => ({ build_id: "unknown" }) }).mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    render(<TestUpdates language="en" />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.queryByRole("status")).toBeNull();
    expect(fetcher.mock.calls[0][1].cache).toBe("no-store");
  });

  it("aborts requests on unmount and ignores their late responses", async () => {
    let resolve!: (value: unknown) => void;
    const fetcher = vi.fn().mockImplementation(() => new Promise((done) => { resolve = done; }));
    vi.stubGlobal("fetch", fetcher);
    const view = render(<TestUpdates language="en" />);
    view.unmount();
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { resolve(manifest("new-build")); });
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("manual update checks and desktop downloads", () => {
  it("reports the result of a manual check and recovers from an unavailable manifest", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(manifest("development"))
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(manifest("development")));
    render(<TestUpdates settings />);
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText("Could not check. Try again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText("OpenBudget is up to date")).toBeTruthy();
  });

  it("remembers Later and still opens the available release from About", async () => {
    const checkUpdate = vi.fn().mockResolvedValue({ status: "available", version: "0.1.1" });
    const openRelease = vi.fn().mockResolvedValue(undefined);
    const version = "0.1.0";
    window.openbudgetDesktop = {
      checkUpdate, openRelease, version, defaultServer: "https://budget.example.test",
      request: vi.fn(), status: vi.fn(), sync: vi.fn(), resolve: vi.fn(), onStatus: vi.fn(),
    };
    const first = render(<TestUpdates settings />);
    expect(await screen.findAllByText("OpenBudget 0.1.1 is available")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    first.unmount();
    render(<TestUpdates settings />);
    expect(await screen.findByText("OpenBudget 0.1.1 is available")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open release" }));
    expect(openRelease).toHaveBeenCalledWith("0.1.1");
    expect(checkUpdate).toHaveBeenCalledWith(false);
  });
});
