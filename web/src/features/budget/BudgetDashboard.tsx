import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Dialog, Menu, MenuItem, MenuTrigger, Modal, ModalOverlay, Popover } from "react-aria-components";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Button, PageHeading } from "../../components/ui";
import { DiscardDialog } from "../../components/DraftGuard";
import { DesktopSyncStatus, useDesktopStatus } from "../../components/DesktopSync";
import { UpdateConfirmation, UpdateNotice, UpdateSettings, useApplicationUpdate } from "../../components/UpdateNotice";
import { getAccount, listCategories, logout } from "../../api/client";
import type { Account, RecordType } from "../../api/client";
import { getDesktopBridge } from "../../api/desktop";
import type { DesktopStatus } from "../../api/desktop";
import { CurrencySettings } from "../account/CurrencySettings";
import { AccountSettings } from "../account/AccountSettings";
import { Overview } from "./Overview";
import { CategoryManager } from "./CategoryManager";
import { RecordManager } from "./RecordManager";

import { NavigationIcon } from "../../components/NavigationIcon";
import type { NavigationIconName } from "../../components/NavigationIcon";

type Section = "records" | "categories" | "dashboard" | "settings";
export function BudgetDashboard({ account, onAccountChange, onSignedOut, onSignIn }: { account: Account; onAccountChange: (account: Account) => void; onSignedOut: () => void; onSignIn?: () => void }) {
  const ru = account.preferences.language === "ru"; const t = (en: string, russian: string) => ru ? russian : en; const location = useLocation();
  const section: Section = location.pathname === "/categories" ? "categories" : location.pathname === "/dashboard" ? "dashboard" : location.pathname === "/settings" ? "settings" : "records";
  const [nextType, setNextType] = useState<RecordType>(); const [allowTypeSwitch, setAllowTypeSwitch] = useState(false); const [dirty, setDirty] = useState(false); const [confirmLogout, setConfirmLogout] = useState(false); const busy = useIsMutating() > 0;
  useEffect(() => { const changed = (event: Event) => { const detail = (event as CustomEvent<{ dirty: boolean; allowTypeSwitch?: boolean }>).detail; setDirty(Boolean(detail.dirty)); setAllowTypeSwitch(Boolean(detail.allowTypeSwitch)); }; window.addEventListener("openbudget:draft", changed); return () => window.removeEventListener("openbudget:draft", changed); }, []);
  const [recordType, setRecordType] = useState<RecordType>("expense"); const queryClient = useQueryClient();
  const desktop = getDesktopBridge();
  const update = useApplicationUpdate();
  const updateProps = { update, language: account.preferences.language, isBusy: busy };
  const guest = Boolean(desktop && account.id < 0);
  const desktopStatus = useDesktopStatus();
  const previousStatus = useRef<DesktopStatus>(undefined);
  useEffect(() => {
    if (!desktopStatus || desktopStatus.state === "syncing") return;
    const previous = previousStatus.current;
    previousStatus.current = desktopStatus;
    if (!previous) return;
    if (desktopStatus.state === "signin") {
      if (!guest && previous.state !== "signin") {
        window.dispatchEvent(new Event("openbudget:unauthorized"));
        return;
      }
    }
    const reconnected = previous.state === "offline" && desktopStatus.state !== "offline";
    if (!reconnected && previous.revision === desktopStatus.revision) return;
    let active = true;
    void queryClient.invalidateQueries();
    void getAccount().then((current) => {
      if (active && current.id === account.id) onAccountChange(current);
    }).catch(() => { /* The current account remains usable until revalidated. */ });
    return () => { active = false; };
  }, [account.id, desktopStatus, guest, onAccountChange, queryClient]);
  const categories = useQuery({ queryKey: ["categories", recordType], queryFn: () => listCategories(recordType), enabled: section === "records" });
  const signOut = useMutation({ mutationFn: logout, onMutate: async () => { if (!desktop) { await queryClient.cancelQueries(); queryClient.removeQueries(); } }, onSuccess: () => { queryClient.clear(); onSignedOut(); } });
  const requestLogout = () => { if (busy) return; if (dirty) setConfirmLogout(true); else signOut.mutate(); };
  const chooseType = (type: RecordType) => { if (type === recordType) return; if (section === "categories" && dirty && !allowTypeSwitch) setNextType(type); else setRecordType(type); };
  const icon = (name: NavigationIconName) => <NavigationIcon name={name} />;
  const currencyChange = section === "settings" && new URLSearchParams(location.search).get("currency") === "change";
  const categoryTypeControls = <div className="ob-segmented" aria-label={t("Record type", "Тип операции")} role="group">
    <Button aria-pressed={recordType === "expense"} onPress={() => chooseType("expense")}>{t("Expenses", "Расходы")}</Button>
    <Button aria-pressed={recordType === "income"} onPress={() => chooseType("income")}>{t("Income", "Доходы")}</Button>
  </div>;
  return <div className="ob-app-shell">{nextType && <DiscardDialog language={account.preferences.language} pending={busy} onDiscard={() => { setRecordType(nextType); setNextType(undefined); }} onKeep={() => setNextType(undefined)} />}{confirmLogout && <ModalOverlay isOpen isDismissable={!busy} onOpenChange={setConfirmLogout} className="ob-modal-backdrop"><Modal className="ob-modal"><Dialog role="alertdialog" aria-label={t("Discard draft and log out?", "Отменить черновик и выйти?")} className="ob-card ob-settings-card"><h2>{t("Discard draft and log out?", "Отменить черновик и выйти?")}</h2><p>{t("Unsaved changes will be lost.", "Несохранённые изменения будут потеряны.")}</p><Button isDisabled={busy} onPress={() => { setConfirmLogout(false); signOut.mutate(); }}>{t("Discard and log out", "Отменить изменения и выйти")}</Button><Button onPress={() => setConfirmLogout(false)}>{t("Keep editing", "Продолжить редактирование")}</Button></Dialog></Modal></ModalOverlay>}<nav className="ob-navigation" aria-label={t("Primary navigation", "Основная навигация")}>
    <div className="ob-brand">{icon("wallet")}<span>OpenBudget</span></div><Link className="ob-nav-create" to="/records?compose=new">{t("New transaction", "Новая операция")}</Link>
    <NavLink to="/dashboard" aria-label={t("Overview", "Обзор")}><span className="ob-nav-indicator">{icon("overview")}</span><span className="ob-nav-label">{t("Overview", "Обзор")}</span></NavLink>
    <NavLink to="/records" aria-label={t("Transactions", "Операции")} className={section === "categories" ? "active" : undefined}><span className="ob-nav-indicator">{icon("records")}</span><span className="ob-nav-label">{t("Transactions", "Операции")}</span></NavLink>
    <NavLink to="/settings" aria-label={t("Settings", "Настройки")}><span className="ob-nav-indicator">{icon("settings")}</span><span className="ob-nav-label">{t("Settings", "Настройки")}</span></NavLink>
    <div className="ob-nav-account">
      {!guest && <MenuTrigger>
        <Button className="ob-nav-account-trigger" aria-label={t("Account menu", "Меню аккаунта")}>{account.email}</Button>
        <Popover className="ob-menu-popover" placement="top start">
          <Menu className="ob-menu" aria-label={t("Account menu", "Меню аккаунта")}>
            <MenuItem isDisabled={busy} onAction={requestLogout}>{t("Log out", "Выйти")}</MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>}
      {guest ? <Button className="ob-nav-create ob-nav-sign-in" onPress={onSignIn} isDisabled={dirty || busy}>{t("Sign in", "Войти")}</Button>
        : desktop ? <DesktopSyncStatus status={desktopStatus} language={account.preferences.language} onSignOut={requestLogout} />
        : <small>{t("Your data, your server", "Ваши данные, ваш сервер")}</small>}
    </div>
  </nav><main className="ob-main">
    {signOut.error && <p role="alert">{signOut.error.message}</p>}
    {!desktop && dirty && section !== "dashboard" && section !== "settings" && <UpdateNotice {...updateProps} />}
    <UpdateConfirmation {...updateProps} />
    {section === "records" && <RecordManager categories={categories.data ?? []} recordType={recordType} account={account} onAccountChange={onAccountChange} onRecordTypeChange={setRecordType} />}
    {section === "categories" && <CategoryManager categories={[]} recordType={recordType} account={account} onAccountChange={onAccountChange} typeControls={categoryTypeControls} />}
    {section === "dashboard" && <Overview account={account} notice={<UpdateNotice {...updateProps} />} />}
    {section === "settings" && (currencyChange ? <CurrencySettings account={account} onAccountChange={onAccountChange} /> : <>
      <PageHeading title={t("Settings", "Настройки")} language={account.preferences.language} />
      <AccountSettings account={account} onAccountChange={onAccountChange} onSignOut={guest ? undefined : requestLogout} isBusy={busy}
        updateSettings={<UpdateSettings {...updateProps} />} />
    </>)}
  </main></div>;
}
