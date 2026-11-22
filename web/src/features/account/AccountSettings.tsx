import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { APIError, getAccount, saveAccountSettings } from "../../api/client";
import type { Account } from "../../api/client";
import { currencyLabel } from "../budget/money";
import { DraftGuard } from "../../components/DraftGuard";
import { Button, Field, SelectField } from "../../components/ui";

const schema = z.object({
  email: z.email("Enter a valid email address."), current_password: z.string(), new_password: z.string(),
  theme: z.enum(["system", "light", "dark"]), language: z.enum(["en", "ru"]), date_format: z.enum(["DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]), timezone: z.string().min(1),
}).superRefine((v, ctx) => {
  if (Array.from(v.current_password).length > 128) ctx.addIssue({ code: "custom", path: ["current_password"], message: "Use no more than 128 characters." });
  if (v.new_password && (Array.from(v.new_password).length < 8 || Array.from(v.new_password).length > 128 || !/[A-Za-z]/.test(v.new_password) || !/[0-9]/.test(v.new_password))) ctx.addIssue({ code: "custom", path: ["new_password"], message: "Use 8–128 characters with Latin letters and digits." });
});
type FormValues = z.infer<typeof schema>;
function defaults(account: Account): FormValues { return { email: account.email, current_password: "", new_password: "", theme: account.preferences.theme, language: account.preferences.language, date_format: account.preferences.date_format, timezone: account.preferences.timezone }; }

export function AccountSettings({ account, onAccountChange, onSignOut, isBusy, updateSettings }: {
  account: Account;
  onAccountChange: (account: Account) => void;
  onSignOut?: () => void;
  isBusy?: boolean;
  updateSettings?: ReactNode;
}) {
  const [draftBase, setDraftBase] = useState(account);
  const local = account.id < 0;
  const formSchema = (local ? schema.safeExtend({ email: schema.shape.email.or(z.literal("")) }) : schema)
    .superRefine((values, context) => {
      if (!local && (values.email.toLowerCase() !== draftBase.email.toLowerCase() || values.new_password) && !values.current_password) {
        context.addIssue({ code: "custom", path: ["current_password"], message: "Enter your current password." });
      }
    });
  const form = useForm<FormValues>({ resolver: zodResolver(formSchema), defaultValues: defaults(account) });
  const update = useMutation({
    mutationFn: (values: FormValues) => {
      const emailChanged = !local && values.email.toLowerCase() !== draftBase.email.toLowerCase();
      return saveAccountSettings({
        ...(emailChanged ? { email: values.email } : {}),
        ...(emailChanged || values.new_password ? { current_password: values.current_password } : {}),
        ...(values.new_password ? { new_password: values.new_password } : {}),
        preferences: { theme: values.theme, language: values.language, date_format: values.date_format, timezone: values.timezone },
      }, draftBase);
    },
    onSuccess: ({ account: next, sessionRevoked }) => {
      if (sessionRevoked) return;
      onAccountChange(next);
      setDraftBase(next);
      form.reset(defaults(next));
    },
  });
  const reload = useMutation({ mutationFn: getAccount, onSuccess: (next) => { onAccountChange(next); setDraftBase(next); update.reset(); } });
  const ru = form.watch("language") === "ru";
  const t = (en: string, russian: string) => ru ? russian : en;
  return <form className="ob-settings" onSubmit={form.handleSubmit((values) => update.mutate(values))} noValidate>
    <DraftGuard dirty={form.formState.isDirty} pending={update.isPending || reload.isPending} language={account.preferences.language} />
    <fieldset disabled={update.isPending || reload.isPending} className="ob-record-fields ob-settings-sections">
    <section className="ob-card ob-settings-card"><h2>{local ? t("Local budget", "Локальный бюджет") : t("Account", "Аккаунт")}</h2>
      {!local && ([ ["email", "Email", "email"], ["current_password", t("Current password", "Текущий пароль"), "password"], ["new_password", t("New password", "Новый пароль"), "password"] ] as const).map(([name, label, type]) => <Controller key={name} name={name} control={form.control} render={({ field }) => <Field label={label} type={type} value={field.value} onChange={field.onChange} onBlur={field.onBlur} error={form.formState.errors[name] ? (name === "email" ? t("Enter a valid email address.", "Введите корректный адрес электронной почты.") : name === "current_password" ? (form.formState.errors.current_password?.message === "Use no more than 128 characters." ? t("Use no more than 128 characters.", "Используйте не более 128 символов.") : t("Enter your current password.", "Введите текущий пароль.")) : t("Use 8–128 characters with Latin letters and digits.", "Используйте 8–128 символов, латинские буквы и цифры.")) : undefined} help={name === "new_password" ? t("8–128 characters, Latin letters and digits", "8–128 символов, латинские буквы и цифры") : undefined} />} />)}
      <Button className="ob-button-filled ob-button-fit" type="submit" isDisabled={update.isPending}>{update.isPending ? t("Saving…", "Сохранение…") : t("Save changes", "Сохранить изменения")}</Button>
      {update.isSuccess && <p role="status">{t("Changes saved.", "Изменения сохранены.")}</p>}
      {update.error && <div role="alert" className="ob-error">{update.error instanceof APIError && update.error.status === 412 ? t("Account changed elsewhere. Reload the current version; your draft will be kept.", "Аккаунт изменён на другом устройстве. Загрузите текущую версию; черновик сохранится.") : (ru ? "Не удалось сохранить изменения. Проверьте данные и повторите попытку." : update.error.message)}{update.error instanceof APIError && update.error.status === 412 && <Button onPress={() => reload.mutate()} isDisabled={reload.isPending}>{t("Reload current version", "Загрузить текущую версию")}</Button>}</div>}
      {reload.error && <p role="alert">{ru ? "Не удалось загрузить текущую версию." : reload.error.message}</p>}
    </section>
    <section className="ob-card ob-settings-card">
      <h2>{t("Appearance and language", "Оформление и язык")}</h2>
      <fieldset aria-label={t("Theme", "Тема")} className="ob-choice-row ob-settings-themes">
        {([ ["light", t("Light", "Светлая")], ["dark", t("Dark", "Тёмная")], ["system", t("System", "Системная")] ] as const).map(([value, label]) =>
          <label key={value} className="ob-radio ob-choice"><input type="radio" value={value} {...form.register("theme")} />{label}</label>)}
      </fieldset>
      <SelectField label={t("Language", "Язык")} {...form.register("language")}><option value="en">English</option><option value="ru">Русский</option></SelectField>
      <fieldset>
        <legend>{t("Date format", "Формат дат")}</legend>
        <div className="ob-choice-list">
          {([ ["DD.MM.YYYY", "14.11.2026"], ["MM/DD/YYYY", "11/14/2026"], ["YYYY-MM-DD", "2026-11-14"] ] as const).map(([value, example]) =>
            <label key={value} className="ob-radio ob-choice"><input type="radio" value={value} {...form.register("date_format")} />{example} · {value}</label>)}
        </div>
        <small className="ob-settings-caption">{t("Applies throughout the app.", "Используется во всём приложении.")}</small>
      </fieldset>
      <Controller name="timezone" control={form.control} render={({ field }) => <Field label={t("Time zone", "Часовой пояс")} value={field.value} onChange={field.onChange} onBlur={field.onBlur} error={form.formState.errors.timezone ? t("Enter a time zone.", "Введите часовой пояс.") : undefined} />} />
    </section>
    <section className="ob-card ob-settings-card">
      <h2>{t("Currencies", "Валюты")}</h2>
      <Field label={t("Main currency", "Основная валюта")} value={currencyLabel(account.preferences.main_currency, ru ? "ru" : "en")} readOnly />
      <p>{t("Rates load automatically. Existing transactions retain their stored rates.", "Курсы загружаются автоматически. Существующие операции сохраняют свои курсы.")}</p>
      <Link className="ob-button ob-link-button" to="/settings?currency=change">{t("Change main currency", "Изменить основную валюту")}</Link>
      <Link className="ob-button ob-link-button ob-button-tonal" to="/records">{t("Import and export data", "Импорт и экспорт данных")}</Link>
    </section>
    </fieldset>
    <section className="ob-card ob-settings-card">
      <h2>{t("About", "О приложении")}</h2>
      {updateSettings}
      {onSignOut && <Button onPress={onSignOut} isDisabled={isBusy}>{t("Sign out", "Выйти")}</Button>}
    </section>
  </form>;
}
