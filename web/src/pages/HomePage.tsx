import { I18nProvider } from "react-aria-components";
import { useIsMutating } from "@tanstack/react-query";
import { UpdateNotice } from "../components/UpdateNotice";
import { useEffect, useState } from "react";

import { restoreSession } from "../api/client";
import type { Account } from "../api/client";
import { AuthPanel } from "../features/auth/AuthPanel";
import { BudgetDashboard } from "../features/budget/BudgetDashboard";

export function HomePage() {
  const isBusy = useIsMutating() > 0;
  const [account, setAccount] = useState<Account>();
  const [restoring, setRestoring] = useState(true);


  useEffect(() => {
    let active = true;
    void restoreSession()
      .then((restored) => {
        if (active) setAccount(restored);
      })
      .catch(() => { if (active) setAccount(undefined); })
      .finally(() => {
        if (active) setRestoring(false);
      });
    const signedOut = () => setAccount(undefined);
    window.addEventListener("openbudget:unauthorized", signedOut);
    return () => {
      active = false;
      window.removeEventListener("openbudget:unauthorized", signedOut);
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = account?.preferences?.theme ?? localStorage.getItem("openbudget.theme") ?? "system";
    document.documentElement.lang = account?.preferences?.language ?? localStorage.getItem("openbudget.language") ?? "en";
    if (account?.preferences?.language) localStorage.setItem("openbudget.language", account.preferences.language);
  }, [account]);

  if (restoring) {
    return <p className="ob-loading" role="status">{localStorage.getItem("openbudget.language") === "ru" ? "Восстановление сеанса…" : "Restoring session…"}</p>;
  }
  if (!account) return <AuthPanel onAuthenticated={setAccount} />;
  return <I18nProvider locale={account.preferences.language === "ru" ? "ru-RU" : "en-US"}><UpdateNotice language={account.preferences.language} isBusy={isBusy} /><BudgetDashboard account={account} onAccountChange={setAccount} onSignedOut={() => setAccount(undefined)} /></I18nProvider>;
}
