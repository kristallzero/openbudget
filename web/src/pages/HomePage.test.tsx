import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomePage } from "./HomePage";
const mocks = vi.hoisted(() => ({ restoreSession: vi.fn() }));
vi.mock("../api/client", () => mocks);
vi.mock("../components/UpdateNotice", () => ({ UpdateNotice: () => null }));
vi.mock("../features/auth/AuthPanel", () => ({ AuthPanel: ({ sessionRevoked }: { sessionRevoked: boolean }) => <p>{sessionRevoked ? "Sign in again" : "Sign-in form"}</p> }));
vi.mock("../features/budget/BudgetDashboard", () => ({ BudgetDashboard: () => <p>Budget workspace</p> }));
afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); });
function setup() { render(<QueryClientProvider client={new QueryClient()}><HomePage /></QueryClientProvider>); }
describe("session restoration", () => {
  it("restores an account and applies its language and theme", async () => {
    mocks.restoreSession.mockResolvedValue({ preferences: { language: "ru", theme: "dark" } }); setup();
    expect(await screen.findByText("Budget workspace")).toBeTruthy(); expect(document.documentElement.lang).toBe("ru"); expect(document.documentElement.dataset.theme).toBe("dark");
    window.dispatchEvent(new Event("openbudget:unauthorized")); await waitFor(() => expect(screen.getByText("Sign-in form")).toBeTruthy());
  });
  it("routes to sign-in again after the current session has been revoked", async () => {
    mocks.restoreSession.mockResolvedValue({ preferences: { language: "en", theme: "dark" } });
    setup();
    expect(await screen.findByText("Budget workspace")).toBeTruthy();
    window.dispatchEvent(new Event("openbudget:session-revoked"));
    expect(await screen.findByText("Sign in again")).toBeTruthy();
    expect(screen.queryByText("Budget workspace")).toBeNull();
  });
  it("returns to sign-in if session restoration fails", async () => {
    mocks.restoreSession.mockRejectedValue(new Error("offline")); setup(); expect(await screen.findByText("Sign-in form")).toBeTruthy();
  });
});
