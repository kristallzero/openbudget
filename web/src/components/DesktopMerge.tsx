import { useEffect, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { getDesktopBridge } from "../api/desktop";
import type { DesktopMerge } from "../api/desktop";
import { Button } from "./ui";

export function DesktopMergeReview({ language }: { language: "en" | "ru" }) {
  const bridge = getDesktopBridge();
  const [preview, setPreview] = useState<DesktopMerge | null>(null);
  const [selection, setSelection] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const reload = async () => {
    setPreview(await bridge?.mergePreview?.() ?? null);
    setSelection([]);
  };
  useEffect(() => { void reload().catch((reason: Error) => setError(reason.message)); }, [bridge]);
  const apply = async (mode: "merge" | "separate") => {
    if (!preview) return;
    setBusy(true);
    setError("");
    try { await bridge?.merge?.({ mode, token: preview.token, oneRecord: selection }); }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : t("The budgets could not be joined.", "Не удалось объединить данные."));
      await reload().catch(() => {});
    } finally { setBusy(false); }
  };
  return <ModalOverlay isOpen className="ob-modal-backdrop">
    <Modal className="ob-modal ob-desktop-sync-modal"><Dialog className="ob-card ob-settings-card">
      <Heading slot="title">{t("Review local budget", "Проверьте локальный бюджет")}</Heading>
      {!preview && !error && <p role="status">{t("Preparing preview…", "Подготовка предпросмотра…")}</p>}
      {preview && <>
        <p>{t(`Local transactions: ${preview.count}. Categories: ${preview.categoryCount}.`, `Локальных операций: ${preview.count}. Категорий: ${preview.categoryCount}.`)}</p>
        {!!preview.duplicates.length && <p>{t("Possible duplicates. Both transactions are kept by default.", "Возможные дубли. По умолчанию сохраняются обе операции.")}</p>}
        {preview.duplicates.map(({ local, matches }) => <section key={local.id} className="ob-desktop-sync-conflict">
          <h3>{local.category.name} · {local.occurred_on}</h3>
          <p>{t("Local", "На устройстве")}: {local.amount} {local.currency} · {local.description}</p>
          {matches.map((record) => <p key={record.id}>{t("Server", "На сервере")}: {record.amount} {record.currency} · {record.description}</p>)}
          <label className="ob-radio"><input type="checkbox" checked={selection.includes(local.id)} disabled={busy}
            onChange={(event) => setSelection(event.target.checked ? [...selection, local.id] : selection.filter((id) => id !== local.id))} />
            {t("Treat as one transaction", "Считать одной операцией")}</label>
        </section>)}
        <div className="ob-desktop-sync-actions">
          <Button className="ob-button-filled" isDisabled={busy} onPress={() => void apply("merge")}>{t("Merge budgets", "Объединить бюджеты")}</Button>
          <Button isDisabled={busy} onPress={() => void apply("separate")}>{t("Keep separate", "Оставить отдельно")}</Button>
        </div>
      </>}
      {error && <p role="alert">{error}</p>}
      {error && !preview && <Button onPress={() => void reload().catch((reason: Error) => setError(reason.message))}>{t("Retry", "Повторить")}</Button>}
    </Dialog></Modal>
  </ModalOverlay>;
}
