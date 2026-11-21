import { I18nProvider } from "react-aria-components";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
import { z } from "zod";

import { authenticate, getDefaultServerAddress, getServerAddress, RegistrationPreferencesError, setServerAddress, updateAccount } from "../../api/client";
import type { Account } from "../../api/client";
import { getDesktopBridge } from "../../api/desktop";
import { Button, Field, PageHeading, SelectField } from "../../components/ui";
import { NavigationIcon } from "../../components/NavigationIcon";

const schema = z.object({ email: z.email("Enter a valid email address."), password: z.string().min(1, "Enter your password.") });
type Credentials = z.infer<typeof schema>;

export function AuthPanel({ onAuthenticated, sessionRevoked = false }: {
  onAuthenticated: (account: Account) => void;
  sessionRevoked?: boolean;
}) {
  const [language, setLanguage] = useState<"en" | "ru">(() => localStorage.getItem("openbudget.language") === "ru" ? "ru" : "en");
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const [theme, setTheme] = useState(() => localStorage.getItem("openbudget.theme") ?? "system");
  const [dateFormat, setDateFormat] = useState(() => localStorage.getItem("openbudget.date_format") ?? "DD.MM.YYYY");
  const [mode, setMode] = useState<"login" | "register">("login");
  const [editingServer, setEditingServer] = useState(false);
  const [draftServer, setDraftServer] = useState(getServerAddress);
  const [serverError, setServerError] = useState("");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useForm<Credentials>({ resolver: zodResolver(schema), defaultValues: { email: "", password: "" } });
  const authentication = useMutation({
    mutationFn: (values: Credentials) => authenticate(mode, values),
    onSuccess: (account) => { queryClient.clear(); onAuthenticated(account); void navigate("/dashboard", { replace: true }); },
  });
  const preferencesRetry = useMutation({
    mutationFn: (error: RegistrationPreferencesError) => updateAccount({ preferences: error.preferences }, error.account),
    onSuccess: (account) => { queryClient.clear(); onAuthenticated(account); void navigate("/dashboard", { replace: true }); },
  });
  const submit = form.handleSubmit((values) => {
    if (mode === "register" && (Array.from(values.password).length < 8 || Array.from(values.password).length > 128 || !/[A-Za-z]/.test(values.password) || !/[0-9]/.test(values.password))) {
      form.setError("password", { message: t("Use 8–128 characters with Latin letters and digits.", "Используйте 8–128 символов, латинские буквы и цифры.") });
      return;
    }
    authentication.mutate(values);
  });
  function applyServer(address: string) {
    try { const previous = getServerAddress(); setServerAddress(address); if (getServerAddress() !== previous) { form.reset({ email: "", password: "" }); authentication.reset(); queryClient.clear(); } setServerError(""); setEditingServer(false); }
    catch {
      setServerError(getDesktopBridge()
        ? t("Enter an HTTPS server address. HTTP is available for localhost.", "Укажите HTTPS-адрес сервера. HTTP доступен для localhost.")
        : t("Enter a server address including http:// or https://.", "Введите адрес сервера с http:// или https://."));
    }
  }
  const authError = authentication.error;
  const rateLimited = authError && "status" in authError && authError.status === 429;
  const pendingPreferences = authentication.error instanceof RegistrationPreferencesError ? authentication.error : undefined;
  const title = editingServer ? t("Custom server", "Свой сервер") : mode === "login" ? t("Sign in", "Вход") : t("Create account", "Создать аккаунт");
  function closeServer() { setServerError(""); setEditingServer(false); }
  function switchMode() {
    setMode(mode === "login" ? "register" : "login");
    authentication.reset();
    form.clearErrors();
  }
  function switchLanguage() {
    const next = language === "en" ? "ru" : "en";
    setLanguage(next);
    document.documentElement.lang = next;
    localStorage.setItem("openbudget.language", next);
    localStorage.setItem("openbudget.auth.language", next);
  }
  const showBack = !pendingPreferences && (editingServer || mode === "register");
  return <I18nProvider locale={language === "ru" ? "ru-RU" : "en-US"}><main className="ob-auth-page">
    <PageHeading title={title} language={language} back={showBack && <Button
      className="ob-button-icon ob-mobile-back"
      aria-label={t("Go back", "Назад")}
      isDisabled={authentication.isPending}
      onPress={editingServer ? closeServer : switchMode}
    ><NavigationIcon name="back" /></Button>} />
    {pendingPreferences ? <section className="ob-card ob-auth-card"><h2>{t("Account created", "Аккаунт создан")}</h2><p role="alert">{t("Your selected preferences could not be saved. Retry without creating the account again.", "Не удалось сохранить настройки. Повторите попытку без повторного создания аккаунта.")}</p>{preferencesRetry.error && <p role="alert">{t("Could not save the preferences. Please retry.", "Не удалось сохранить настройки. Повторите попытку.")}</p>}<Button className="ob-button-filled" isDisabled={preferencesRetry.isPending} onPress={() => preferencesRetry.mutate(pendingPreferences)}>{preferencesRetry.isPending ? t("Saving…", "Сохранение…") : t("Retry", "Повторить")}</Button><Button isDisabled={preferencesRetry.isPending} onPress={() => { queryClient.clear(); onAuthenticated(pendingPreferences.account); void navigate("/dashboard", { replace: true }); }}>{t("Continue with account defaults", "Продолжить с настройками аккаунта")}</Button></section> : editingServer ? <section className="ob-card ob-auth-card">
      <h2>{t("Connect to your server", "Подключение к серверу")}</h2><p>{t("Enter the address of your OpenBudget server.", "Введите адрес вашего сервера OpenBudget.")}</p>
      <Field label={t("Server address", "Адрес сервера")} autoFocus value={draftServer} onChange={(event) => setDraftServer(event.target.value)} help={t("Use a full address, including https://.", "Укажите полный адрес, включая https://.")} error={serverError} />
      <Button className="ob-button-filled" onPress={() => applyServer(draftServer)}>{t("Use this server", "Использовать сервер")}</Button>
      <Button onPress={() => applyServer(getDefaultServerAddress())}>{t("Use default server", "Использовать сервер по умолчанию")}</Button>
      <Button onPress={closeServer}>{t("Cancel", "Отмена")}</Button>
    </section> : <form className="ob-card ob-auth-card" onSubmit={submit} noValidate>
      <h2>{mode === "login" ? t("Sign in to OpenBudget", "Войти в OpenBudget") : t("Create account", "Создать аккаунт")}</h2><p>{t("Your budget on your server", "Ваш бюджет на вашем сервере")}</p>
      {sessionRevoked && <p role="status">{t("Your sign-in details changed. Sign in again.", "Данные для входа изменились. Войдите снова.")}</p>}
      <Controller name="email" control={form.control} render={({ field }) => <Field label="Email" type="email" autoComplete="email" value={field.value} onChange={field.onChange} onBlur={field.onBlur} error={form.formState.errors.email ? t("Enter a valid email address.", "Введите корректный адрес электронной почты.") : undefined} />} />
      <Controller name="password" control={form.control} render={({ field }) => <Field label={t("Password", "Пароль")} type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={field.value} onChange={field.onChange} onBlur={field.onBlur} error={form.formState.errors.password ? (form.formState.errors.password.message === "Enter your password." ? t("Enter your password.", "Введите пароль.") : form.formState.errors.password.message) : undefined} help={mode === "register" ? t("8–128 characters, Latin letters and digits", "8–128 символов, латинские буквы и цифры") : undefined} />} />
      <Button isDisabled={authentication.isPending} onPress={() => { setDraftServer(getServerAddress()); setEditingServer(true); }}>{t("Enter a custom server address", "Ввести свой адрес сервера")}</Button>
      {getServerAddress() !== getDefaultServerAddress() && <p className="ob-server">{getServerAddress()}</p>}
      {authError && <p role="alert" className="ob-error">{language === "ru"
        ? rateLimited ? "Слишком много попыток. Подождите и попробуйте снова." : "Не удалось войти. Проверьте адрес сервера и данные аккаунта."
        : authError.message}</p>}
      <Button className="ob-button-filled" type="submit" isDisabled={authentication.isPending}>{authentication.isPending ? (mode === "login" ? t("Signing in…", "Вход…") : t("Creating account…", "Создание аккаунта…")) : mode === "login" ? t("Sign in", "Войти") : title}</Button>
      <Button isDisabled={authentication.isPending} onPress={switchMode}>{mode === "login" ? t("Create account", "Создать аккаунт") : t("I already have an account", "У меня уже есть аккаунт")}</Button>
    </form>}
    {!pendingPreferences && !editingServer && <div className="ob-auth-preferences">
      <SelectField label={t("Theme", "Тема")} disabled={authentication.isPending} value={theme} onChange={(event) => {
        const next = event.target.value;
        setTheme(next);
        localStorage.setItem("openbudget.theme", next);
        document.documentElement.dataset.theme = next;
      }}>
        <option value="system">{t("System", "Системная")}</option>
        <option value="light">{t("Light", "Светлая")}</option>
        <option value="dark">{t("Dark", "Тёмная")}</option>
      </SelectField>
      <SelectField label={t("Date format", "Формат даты")} disabled={authentication.isPending} value={dateFormat} onChange={(event) => {
        setDateFormat(event.target.value);
        localStorage.setItem("openbudget.date_format", event.target.value);
      }}>
        <option value="DD.MM.YYYY">14.11.2026 · DD.MM.YYYY</option>
        <option value="MM/DD/YYYY">11/14/2026 · MM/DD/YYYY</option>
        <option value="YYYY-MM-DD">2026-11-14 · YYYY-MM-DD</option>
      </SelectField>
      <Button isDisabled={authentication.isPending} onPress={switchLanguage}>{language === "en" ? "Русский" : "English"}</Button>
    </div>}
  </main></I18nProvider>;
}
