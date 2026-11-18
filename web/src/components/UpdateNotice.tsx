import { useEffect, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";

import { Button } from "./ui";

declare const __OPENBUDGET_VERSION__: string;
declare const __OPENBUDGET_BUILD_ID__: string;

export const appVersion = typeof __OPENBUDGET_VERSION__ === "undefined" ? "0.1.0-dev" : __OPENBUDGET_VERSION__;
const buildIdentity = typeof __OPENBUDGET_BUILD_ID__ === "undefined" ? "development" : __OPENBUDGET_BUILD_ID__;

export function UpdateNotice({ language, isBusy = false, onReload = () => window.location.reload() }: { language: "en" | "ru"; isBusy?: boolean; onReload?: () => void }) {
  const [available, setAvailable] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const t = (en: string, ru: string) => language === "ru" ? ru : en;

  useEffect(() => {
    let disposed = false;
    let request: AbortController | undefined;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}app-version.json`, { cache: "no-store", credentials: "same-origin", signal: current.signal });
        if (!response.ok) return;
        const manifest: unknown = await response.json();
        if (disposed || current.signal.aborted || !manifest || typeof manifest !== "object") return;
        const value = manifest as { version?: unknown; build_id?: unknown };
        if (typeof value.version !== "string" || !value.version || typeof value.build_id !== "string" || !value.build_id) return;
        if (value.build_id !== buildIdentity) setAvailable(true);
      } catch { /* An unavailable manifest must not interrupt budgeting. */ }
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 60_000);
    document.addEventListener("visibilitychange", check);
    return () => { disposed = true; request?.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, []);

  if (!available) return null;
  return <>
    <aside className="ob-card ob-update-notice" aria-label={t("Application update", "Обновление приложения")}>
      <p role="status">{t("An OpenBudget update is available.", "Доступно обновление OpenBudget.")}</p>
      <Button isDisabled={isBusy} onPress={() => setConfirm(true)}>{t("Review update", "Обновить приложение")}</Button>
      {isBusy && <p>{t("Wait for the current operation to finish before reloading.", "Дождитесь завершения текущей операции перед обновлением.")}</p>}
    </aside>
    <ModalOverlay isOpen={confirm} onOpenChange={setConfirm} className="ob-modal-overlay" isDismissable={!isBusy}>
      <Modal className="ob-modal"><Dialog>
        <Heading slot="title">{t("Reload OpenBudget?", "Перезагрузить OpenBudget?")}</Heading>
        <p>{t("Save your changes before reloading, or reload and discard unsaved changes.", "Сохраните изменения перед перезагрузкой или перезагрузите приложение, отменив несохранённые изменения.")}</p>
        <div className="ob-dialog-actions">
          <Button onPress={() => setConfirm(false)}>{t("Keep editing", "Продолжить редактирование")}</Button>
          <Button isDisabled={isBusy} onPress={() => { if (!isBusy) onReload(); }}>{t("Reload and discard unsaved changes", "Перезагрузить и отменить изменения")}</Button>
        </div>
      </Dialog></Modal>
    </ModalOverlay>
  </>;
}
