import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";

import { getDesktopBridge } from "../api/desktop";
import { Button } from "./ui";

declare const __OPENBUDGET_VERSION__: string;
declare const __OPENBUDGET_BUILD_ID__: string;

const webVersion = typeof __OPENBUDGET_VERSION__ === "undefined" ? "0.1.0" : __OPENBUDGET_VERSION__;
const buildIdentity = typeof __OPENBUDGET_BUILD_ID__ === "undefined" ? "development" : __OPENBUDGET_BUILD_ID__;
type AvailableUpdate = { identity: string; version: string };
type CheckStatus = "idle" | "checking" | "current" | "unavailable";

function reloadApplication() {
  window.dispatchEvent(new Event("openbudget:reload-confirmed"));
  window.location.reload();
}

export function useApplicationUpdate(onReload = reloadApplication) {
  const desktop = getDesktopBridge();
  const version = desktop?.version ?? webVersion;
  const storageKey = desktop ? "openbudget.desktop.dismissed-release" : "openbudget.web.dismissed-build";
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(storageKey));
  const [available, setAvailable] = useState<AvailableUpdate>();
  const [status, setStatus] = useState<CheckStatus>("idle");
  const [confirm, setConfirm] = useState(false);
  const request = useRef<{ controller: AbortController; manual: boolean }>(undefined);

  const check = useCallback(async (manual = false) => {
    if (!manual && (document.visibilityState === "hidden" || request.current?.manual)) return;
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { controller, manual };
    if (manual) setStatus("checking");
    try {
      let next: AvailableUpdate | undefined;
      if (desktop) {
        const release = await desktop.checkUpdate?.(manual);
        if (!release || release.status === "unavailable") throw new Error("Update check unavailable.");
        if (release.status === "available") next = { identity: release.version, version: release.version };
      } else {
        const response = await fetch(`${import.meta.env.BASE_URL}app-version.json`, {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Update manifest unavailable.");
        const manifest = await response.json();
        if (typeof manifest?.version !== "string" || !manifest.version ||
            typeof manifest.build_id !== "string" || !manifest.build_id) throw new Error("Invalid update manifest.");
        if (manifest.build_id !== buildIdentity) next = { identity: manifest.build_id, version: manifest.version };
      }
      if (controller.signal.aborted) return;
      setAvailable(next);
      if (manual) setStatus(next ? "idle" : "current");
    } catch {
      if (!controller.signal.aborted && manual) setStatus("unavailable");
    } finally {
      if (request.current?.controller === controller) request.current = undefined;
    }
  }, [desktop]);

  useEffect(() => {
    void check();
    const onVisible = () => { void check(); };
    document.addEventListener("visibilitychange", onVisible);
    if (desktop) window.addEventListener("focus", onVisible);
    const timer = desktop ? undefined : window.setInterval(onVisible, 60_000);
    return () => {
      request.current?.controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(timer);
    };
  }, [check, desktop]);

  return {
    desktop: Boolean(desktop), version, available, status, confirm, setConfirm, onReload,
    showNotice: Boolean(available && available.identity !== dismissed),
    check: () => { void check(true); },
    dismiss() {
      if (!available) return;
      setDismissed(available.identity);
      localStorage.setItem(storageKey, available.identity);
    },
    activate() {
      if (!available) return;
      if (desktop) {
        void desktop.openRelease?.(available.version).catch(() => {
          setStatus("unavailable");
          setAvailable(undefined);
        });
      } else {
        setConfirm(true);
      }
    },
  };
}

type UpdateProps = {
  update: ReturnType<typeof useApplicationUpdate>;
  language: "en" | "ru";
  isBusy?: boolean;
};

function notice(version: string, language: UpdateProps["language"]) {
  return language === "ru" ? `Доступна версия OpenBudget ${version}` : `OpenBudget ${version} is available`;
}

function UpdateAction({ update, language, isBusy }: UpdateProps) {
  const label = update.desktop
    ? (language === "ru" ? "Открыть релиз" : "Open release")
    : (language === "ru" ? "Перезагрузить" : "Reload");
  return <Button className="ob-button-filled" isDisabled={!update.desktop && isBusy} onPress={update.activate}>{label}</Button>;
}

export function UpdateNotice({ update, language, isBusy }: UpdateProps) {
  if (!update.available || !update.showNotice) return null;
  const ru = language === "ru";
  return <aside className="ob-update-notice" aria-label={ru ? "Обновление приложения" : "Application update"}>
    <div>
      <p role="status">{notice(update.available.version, language)}</p>
      {!update.desktop && isBusy && <p>{ru
        ? "Дождитесь завершения текущей операции перед перезагрузкой."
        : "Wait for the current operation to finish before reloading."}</p>}
    </div>
    <div className="ob-update-actions">
      <UpdateAction update={update} language={language} isBusy={isBusy} />
      <Button onPress={update.dismiss}>{ru ? "Позже" : "Later"}</Button>
    </div>
  </aside>;
}

export function UpdateSettings({ update, language, isBusy }: UpdateProps) {
  const ru = language === "ru";
  return <>
    <p>OpenBudget · {update.version}</p>
    <Button isDisabled={update.status === "checking"} onPress={update.check}>{ru ? "Проверить обновления" : "Check for updates"}</Button>
    {update.status === "checking" && <p role="status">{ru ? "Проверяем обновления…" : "Checking for updates…"}</p>}
    {update.status === "unavailable" && <p role="status">{ru ? "Не удалось проверить. Повторите попытку." : "Could not check. Try again."}</p>}
    {update.status === "current" && <p role="status">{ru ? "Установлена актуальная версия" : "OpenBudget is up to date"}</p>}
    {update.available && update.status !== "checking" && <>
      <p role="status">{notice(update.available.version, language)}</p>
      <UpdateAction update={update} language={language} isBusy={isBusy} />
    </>}
  </>;
}

export function UpdateConfirmation({ update, language, isBusy }: UpdateProps) {
  const ru = language === "ru";
  return <ModalOverlay isOpen={update.confirm} onOpenChange={update.setConfirm} className="ob-modal-overlay" isDismissable={!isBusy}>
    <Modal className="ob-modal ob-update-dialog"><Dialog>
      <Heading slot="title">{ru ? "Перезагрузить OpenBudget?" : "Reload OpenBudget?"}</Heading>
      <div className="ob-update-detail">
        {update.available && <p><strong>{notice(update.available.version, language)}</strong></p>}
        <p>{ru ? "Сохраните изменения перед перезагрузкой или перезагрузите приложение без сохранения."
          : "Save your changes before reloading, or reload and discard unsaved changes."}</p>
      </div>
      <div className="ob-dialog-actions">
        <Button onPress={() => update.setConfirm(false)}>{ru ? "Продолжить редактирование" : "Keep editing"}</Button>
        <Button className="ob-button-filled" isDisabled={isBusy} onPress={() => { if (!isBusy) update.onReload(); }}>
          {ru ? "Перезагрузить без сохранения" : "Reload without saving"}
        </Button>
      </div>
    </Dialog></Modal>
  </ModalOverlay>;
}
