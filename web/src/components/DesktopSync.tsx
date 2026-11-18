import { useEffect, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { getDesktopBridge } from "../api/desktop";
import type { DesktopConflict, DesktopStatus } from "../api/desktop";
import { Button } from "./ui";
import { DesktopMergeReview } from "./DesktopMerge";
import "./desktop-sync.css";

export function useDesktopStatus() {
  const bridge = getDesktopBridge();
  const [status, setStatus] = useState<DesktopStatus>();

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    let receivedUpdate = false;
    const stop = bridge.onStatus((update) => {
      receivedUpdate = true;
      if (active) setStatus(update);
    });
    void bridge.status().then((initial) => {
      if (active && !receivedUpdate) setStatus(initial);
    }).catch(() => { /* Requests surface transport errors to the user. */ });
    const reconnect = () => { void bridge.sync().catch(() => {}); };
    window.addEventListener("online", reconnect);
    return () => {
      active = false;
      stop();
      window.removeEventListener("online", reconnect);
    };
  }, [bridge]);

  return status;
}

export function DesktopSyncStatus({ status, language, onSignOut }: { status?: DesktopStatus; language: "en" | "ru"; onSignOut?: () => void }) {
  const bridge = getDesktopBridge();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!bridge) return null;

  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const state = status?.state;
  const label = state === "offline" ? t("Offline", "Офлайн")
    : state === "conflict" ? t("Review changes", "Проверить изменения")
    : state === "signin" ? t("Sign-in required", "Нужно войти")
    : state === "syncing" || state === undefined ? t("Syncing…", "Синхронизация…")
    : status?.pending ? t("Changes pending", "Есть изменения")
    : status?.ready === false ? t("Preparing offline data…", "Подготовка офлайн-данных…") : t("Synced", "Синхронизировано");

  const run = async (action: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try { await action(); }
    catch { setError(t("The action could not be completed. Your changes are still saved locally.", "Не удалось выполнить действие. Изменения по-прежнему сохранены на этом устройстве.")); }
    finally { setBusy(false); }
  };

  return <>
    {status?.mergeRequired && <DesktopMergeReview language={language} />}
    <Button className="ob-desktop-sync-button" aria-label={`${t("Synchronization", "Синхронизация")}: ${label}`} onPress={() => { setError(""); setOpen(true); }}>
      <span className="ob-desktop-sync-dot" data-state={state} aria-hidden="true" />
      <span className="ob-desktop-sync-label" role="status">{label}</span>
    </Button>
    <ModalOverlay className="ob-modal-backdrop" isOpen={open} onOpenChange={setOpen} isDismissable={!busy}>
      <Modal className="ob-modal ob-desktop-sync-modal">
        <Dialog className="ob-card ob-settings-card">
          <Heading slot="title">{t("Synchronization", "Синхронизация")}</Heading>
          <p>{label}</p>
          <p>{t("Changes waiting to sync", "Изменений ожидают синхронизации")}: {status?.pending ?? 0}</p>
          {status?.lastSync && <p>{t("Last sync", "Последняя синхронизация")}: {new Intl.DateTimeFormat(language, { dateStyle: "short", timeStyle: "short" }).format(new Date(status.lastSync))}</p>}
          {state === "offline" && <p>{status?.ready
            ? t("The server is unavailable. Supported changes are saved on this device and sent when it reconnects.", "Сервер недоступен. Доступные офлайн-изменения сохраняются на этом устройстве и отправятся после подключения.")
            : t("Connect once to load your transactions and categories for offline use.", "Подключитесь к серверу, чтобы загрузить операции и категории для работы офлайн.")}</p>}
          {status?.conflicts.map((conflict) => <ConflictCard key={conflict.id} conflict={conflict} t={t} busy={busy} onResolve={(action) => void run(() => bridge.resolve(conflict.id, action))} />)}
          {error && <p role="alert">{error}</p>}
          <div className="ob-desktop-sync-actions">
            <Button className="ob-button-filled" isDisabled={busy || state === "syncing"} onPress={() => void run(() => bridge.sync())}>{t("Sync now", "Синхронизировать")}</Button>
            {onSignOut && <Button isDisabled={busy} onPress={() => { setOpen(false); onSignOut(); }}>{t("Sign out", "Выйти")}</Button>}
            <Button onPress={() => setOpen(false)}>{t("Close", "Закрыть")}</Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  </>;
}

type Translate = (en: string, ru: string) => string;
function ConflictCard({ conflict, t, busy, onResolve }: { conflict: DesktopConflict; t: Translate; busy: boolean; onResolve: (action: "discard" | "keep-local") => void }) {
  const [confirm, setConfirm] = useState<"discard" | "keep-local">();
  const category = conflict.path.includes("/categories");
  const move = conflict.path.endsWith("/move");
  const title = conflict.path === "/sync/main-currency" ? t("Main currency change", "Смена основной валюты")
    : conflict.path === "/account" ? t("Account preferences", "Настройки аккаунта")
    : move ? category ? t("Move category", "Перемещение категории") : t("Move transaction", "Перемещение операции")
    : category && conflict.method === "DELETE" ? t("Delete category branch", "Удаление ветки категорий")
    : category ? t("Category change", "Изменение категории")
    : conflict.method === "DELETE" ? t("Delete transaction", "Удаление операции")
    : conflict.method === "POST" ? t("New transaction", "Новая операция") : t("Edit transaction", "Изменение операции");
  return <section className="ob-desktop-sync-conflict">
    <h3>{title}</h3>
    <p>{move && conflict.reason === "PRECONDITION_FAILED"
      ? t("The item or its position changed on the server. Review the current order before moving it again.", "Запись или её положение изменились на сервере. Проверьте текущий порядок перед повторным перемещением.")
      : conflict.reason === "NOT_FOUND" ? t("The resource was deleted on the server.", "Объект удалён на сервере.")
      : conflict.reason === "PRECONDITION_FAILED" ? t("The server version changed after you began editing.", "Версия на сервере изменилась после начала редактирования.")
      : t("The server could not accept this local change.", "Сервер не смог принять это локальное изменение.")}</p>
    <dl>
      <dt>{t("Local change", "Локальное изменение")}</dt>
      <dd>{describe(conflict.local, t, move)}</dd>
      <dt>{t("Server version", "Версия на сервере")}</dt>
      <dd>{describe(conflict.server, t, move)}</dd>
    </dl>
    {!confirm ? <div className="ob-desktop-sync-actions">
      <Button isDisabled={busy} onPress={() => setConfirm("discard")}>{t("Keep server version", "Оставить версию сервера")}</Button>
      {conflict.canKeepLocal && <Button isDisabled={busy} onPress={() => setConfirm("keep-local")}>{t("Use local changes", "Применить локальные изменения")}</Button>}
    </div>
      : <>
        <p>{confirm === "keep-local"
          ? t("Apply these edits to the server version shown above?", "Применить эти правки к показанной версии сервера?")
          : conflict.blocked
          ? t(`This removes the change and ${conflict.blocked} dependent changes from the queue.`, `Будет удалено это изменение и зависимые изменения: ${conflict.blocked}.`)
          : t("This removes the change from the sync queue.", "Изменение будет удалено из очереди синхронизации.")}</p>
        <div className="ob-desktop-sync-actions">
          <Button isDisabled={busy} onPress={() => onResolve(confirm)}>{confirm === "keep-local" ? t("Apply changes", "Применить правки") : t("Discard local change", "Удалить локальное изменение")}</Button>
          <Button isDisabled={busy} onPress={() => setConfirm(undefined)}>{t("Cancel", "Отмена")}</Button>
        </div>
      </>}
  </section>;
}

function describe(value: unknown, t: Translate, move: boolean) {
  if (!value || typeof value !== "object") return t("Unavailable", "Недоступно");
  const fields = value as Record<string, unknown>;
  const amount = typeof fields.amount === "string" ? [fields.amount, fields.currency].filter(Boolean).join(" ") : "";
  const position = move && typeof fields.position === "string" ? t(`Position ${fields.position}`, `Позиция ${fields.position}`) : "";
  const prefs = fields.preferences as Record<string, unknown> | undefined;
  const settings = prefs && [prefs.main_currency, prefs.theme, prefs.language, prefs.timezone, prefs.date_format]
    .filter((item): item is string => typeof item === "string").join(" · ");
  const values = [fields.name, amount, fields.occurred_on, fields.description, position, settings]
    .filter((item): item is string => typeof item === "string" && item.length > 0);
  return values.join(" · ") || t("No displayable details", "Нет данных для отображения");
}
