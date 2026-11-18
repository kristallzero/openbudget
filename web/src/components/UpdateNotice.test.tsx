import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UpdateNotice } from "./UpdateNotice";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const manifest = (build_id: string) => ({ ok: true, json: async () => ({ version: "0.1.0-dev", build_id }) });

describe("deliberate web updates", () => {
  it("requires an explicit discard decision and can return to the draft", async () => {
    const reload = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(manifest("new-build")));
    render(<UpdateNotice language="en" onReload={reload} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review update" }));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Review update" }));
    fireEvent.click(screen.getByRole("button", { name: "Reload and discard unsaved changes" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps pending mutations safe and localizes the notice", async () => {
    const reload = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(manifest("new-build")));
    const view = render(<UpdateNotice language="ru" isBusy onReload={reload} />);
    const button = await screen.findByRole("button", { name: "Обновить приложение" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<UpdateNotice language="ru" onReload={reload} />);
    fireEvent.click(button);
    view.rerender(<UpdateNotice language="ru" isBusy onReload={reload} />);
    fireEvent.click(screen.getByRole("button", { name: "Перезагрузить и отменить изменения" }));
    expect(reload).not.toHaveBeenCalled();
  });

  it("ignores matching builds, malformed responses and offline failures", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(manifest("development")).mockResolvedValueOnce({ ok: true, json: async () => ({ build_id: "unknown" }) }).mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    render(<UpdateNotice language="en" />);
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
    const view = render(<UpdateNotice language="en" />);
    view.unmount();
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { resolve(manifest("new-build")); });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
