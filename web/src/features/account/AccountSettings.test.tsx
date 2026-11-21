import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, Link, MemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountSettings } from "./AccountSettings";
import type { Account } from "../../api/client";

const api = vi.hoisted(() => {
  class APIError extends Error { constructor(message: string, readonly status: number, readonly code: string) { super(message); } }
  return { APIError, getAccount: vi.fn(), saveAccountSettings: vi.fn() };
});
vi.mock("../../api/client", () => api);
const account: Account = { id: 1, email: "old@example.com", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY", timezone: "UTC", main_currency: "USD", record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" } };
afterEach(() => { cleanup(); vi.clearAllMocks(); });
describe("account conflict", () => {
  it("reloads the current version while preserving the user's draft", async () => {
    api.saveAccountSettings.mockRejectedValueOnce(new api.APIError("stale", 412, "PRECONDITION_FAILED"));
    api.getAccount.mockResolvedValueOnce({ ...account, email: "other@example.com" });
    const onAccountChange = vi.fn();
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}><MemoryRouter><AccountSettings account={account} onAccountChange={onAccountChange} /></MemoryRouter></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "draft@example.com" } });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "oldpassword1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reload current version" }));
    await waitFor(() => expect(onAccountChange).toHaveBeenCalledWith(expect.objectContaining({ email: "other@example.com" })));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("draft@example.com");
  });
  it("validates password changes without losing entered values", async () => {
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><AccountSettings account={account} onAccountChange={vi.fn()} /></MemoryRouter></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "bad" } }); fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/Use 8–128 characters with Latin letters and digits/)).toBeTruthy(); expect(screen.getByText("Enter your current password.")).toBeTruthy(); expect(api.saveAccountSettings).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "password1" } }); fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "oldpassword1" } }); api.saveAccountSettings.mockResolvedValue({ account, sessionRevoked: false }); fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.saveAccountSettings).toHaveBeenCalledWith(expect.objectContaining({ current_password: "oldpassword1", new_password: "password1" }), account));
  });

  it("requires the current password for an email change and keeps signed-out account data out of the page", async () => {
    const onAccountChange = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><AccountSettings account={account} onAccountChange={onAccountChange} /></MemoryRouter></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "next@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter your current password.")).toBeTruthy();
    expect(api.saveAccountSettings).not.toHaveBeenCalled();

    api.saveAccountSettings.mockResolvedValueOnce({ account: { ...account, email: "next@example.com" }, sessionRevoked: true });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "oldpassword1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Changes saved.");
    expect(api.saveAccountSettings).toHaveBeenCalledWith(expect.objectContaining({ email: "next@example.com", current_password: "oldpassword1" }), account);
    expect(onAccountChange).not.toHaveBeenCalled();
  });

  it("saves preferences without resubmitting an equivalent email or a password", async () => {
    api.saveAccountSettings.mockResolvedValueOnce({ account, sessionRevoked: false });
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><AccountSettings account={account} onAccountChange={vi.fn()} /></MemoryRouter></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "OLD@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Changes saved.");
    expect(Object.keys(api.saveAccountSettings.mock.calls[0][0])).toEqual(["preferences"]);
  });

  it("blocks same-path navigation to currency settings while a draft is dirty", async () => {
    const router = createMemoryRouter([{ path: "/settings", element: <><Link to="/settings?currency=change">Currency</Link><AccountSettings account={account} onAccountChange={vi.fn()} /></> }], { initialEntries: ["/settings"] });
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "draft@example.com" } }); fireEvent.click(screen.getByRole("link", { name: "Currency" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy(); fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("draft@example.com"); expect(router.state.location.search).toBe("");
  });

});
