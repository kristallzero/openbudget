import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthPanel } from "./AuthPanel";

const api = vi.hoisted(() => ({ RegistrationPreferencesError: class RegistrationPreferencesError extends Error { constructor(readonly account: object, readonly preferences: { language: string }) { super("preference failed"); } }, updateAccount: vi.fn(), authenticate: vi.fn(), getDefaultServerAddress: vi.fn(() => "http://localhost:3000"), getServerAddress: vi.fn(() => "http://localhost:3000"), setServerAddress: vi.fn() }));
vi.mock("../../api/client", () => api);
beforeEach(() => {
  let server = "http://localhost:3000";
  api.getServerAddress.mockImplementation(() => server);
  api.setServerAddress.mockImplementation((value: string) => { server = new URL(value).origin; });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); vi.unstubAllGlobals(); });
function renderAuth() { return render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><AuthPanel onAuthenticated={vi.fn()} /></MemoryRouter></QueryClientProvider>); }
describe("authentication server draft", () => {
  it.each([false, true])("opens a previously selected server only on request (desktop=%s)", (desktop) => {
    if (desktop) vi.stubGlobal("openbudgetDesktop", { defaultServer: "http://localhost:8088" });
    api.setServerAddress("https://budget.example");
    renderAuth();
    expect(screen.queryByLabelText("Server address")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enter a custom server address" }));
    expect((screen.getByLabelText("Server address") as HTMLInputElement).value).toBe("https://budget.example");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Server address")).toBeNull();
  });
  it("stores and applies explicitly selected appearance preferences", () => {
    renderAuth();
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "dark" } });
    fireEvent.change(screen.getByLabelText("Date format"), { target: { value: "MM/DD/YYYY" } });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("openbudget.theme")).toBe("dark");
    expect(localStorage.getItem("openbudget.date_format")).toBe("MM/DD/YYYY");
    fireEvent.click(screen.getByRole("button", { name: "Русский" }));
    expect(localStorage.getItem("openbudget.auth.language")).toBe("ru");
  });
  it("switches the authentication and server editor to Russian", () => {
    renderAuth();
    fireEvent.click(screen.getByRole("button", { name: "Русский" }));
    expect(screen.getByRole("heading", { name: "Войти в OpenBudget" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ввести свой адрес сервера" }));
    expect(screen.getByLabelText("Адрес сервера")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Отмена" })).toBeTruthy();
  });
  it("cancels a draft without contacting or applying a server", () => {
    renderAuth();
    fireEvent.click(screen.getByRole("button", { name: "Enter a custom server address" }));
    fireEvent.change(screen.getByLabelText("Server address"), { target: { value: "https://draft.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.setServerAddress).not.toHaveBeenCalled();
    expect(api.authenticate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });
  it("applies a server without submitting credentials", () => {
    renderAuth();
    fireEvent.click(screen.getByRole("button", { name: "Enter a custom server address" }));
    fireEvent.change(screen.getByLabelText("Server address"), { target: { value: "https://budget.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this server" }));
    expect(api.setServerAddress).toHaveBeenCalledWith("https://budget.example");
    expect(api.authenticate).not.toHaveBeenCalled();
  });
  it("preserves credential drafts on cancel or applying the same server, and clears them on an actual switch", () => {
    renderAuth();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "draft@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret123" } });
    fireEvent.click(screen.getByRole("button", { name: "Enter a custom server address" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("draft@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Enter a custom server address" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this server" }));
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("secret123");
    fireEvent.click(screen.getByRole("button", { name: "Enter a custom server address" }));
    fireEvent.change(screen.getByLabelText("Server address"), { target: { value: "https://new.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this server" }));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });
  it("retries a failed registration preference without registering again", async () => {
    const account = { id: 1, email: "test@example.com" };
    api.authenticate.mockRejectedValueOnce(new api.RegistrationPreferencesError(account, { language: "ru" }));
    api.updateAccount.mockResolvedValueOnce(account);
    renderAuth();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "test@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledWith({ preferences: { language: "ru" } }, account));
    expect(api.authenticate).toHaveBeenCalledTimes(1);
  });
  it("continues with the created account when the user chooses defaults", async () => {
    const account = { id: 1, email: "test@example.com" };
    api.authenticate.mockRejectedValueOnce(new api.RegistrationPreferencesError(account, { language: "ru" }));
    const onAuthenticated = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><AuthPanel onAuthenticated={onAuthenticated} /></MemoryRouter></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "test@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue with account defaults" }));
    expect(onAuthenticated).toHaveBeenCalledWith(account);
    expect(api.updateAccount).not.toHaveBeenCalled();
  });

});

it("explains throttled sign-in in Russian", async () => {
  localStorage.setItem("openbudget.language", "ru");
  api.authenticate.mockRejectedValueOnce(Object.assign(new Error("Too many sign-in attempts."), { status: 429 }));
  renderAuth();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "reader@example.test" } });
  fireEvent.change(screen.getByLabelText("Пароль"), { target: { value: "Password2026" } });
  fireEvent.click(screen.getByRole("button", { name: /^Войти$/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Слишком много попыток.");
});
