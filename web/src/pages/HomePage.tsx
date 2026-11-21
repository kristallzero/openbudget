import { I18nProvider } from "react-aria-components";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { UpdateNotice } from "../components/UpdateNotice";
import { useEffect, useState } from "react";

import { getAccount, restoreSession } from "../api/client";
import { getDesktopBridge } from "../api/desktop";
import type { Account } from "../api/client";
import { AuthPanel } from "../features/auth/AuthPanel";
import { BudgetDashboard } from "../features/budget/BudgetDashboard";
import { Button } from "../components/ui";

export function HomePage() {
  const isBusy = useIsMutating() > 0;
  const [account, setAccount] = useState<Account>();
  const [restoring, setRestoring] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [sessionRevoked, setSessionRevoked] = useState(false);
  const queryClient = useQueryClient();
  const desktop = getDesktopBridge();

  useEffect(() => {
    let active = true;
    void restoreSession().then((restored) => restored ?? (desktop ? getAccount() : undefined))
      .then((restored) => {
        if (active) setAccount(restored);
      })
      .catch(() => { if (active) setAccount(undefined); })
      .finally(() => {
        if (active) setRestoring(false);
      });
    const signedOut = () => {
      setAccount(undefined);
      if (desktop) {
        queryClient.clear();
        void getAccount().then((local) => { if (active) setAccount(local); }).catch(() => {});
      }
    };
    const requireSignIn = () => {
      setSigningIn(true);
      setSessionRevoked(true);
      queryClient.clear();
      signedOut();
    };
    window.addEventListener("openbudget:unauthorized", signedOut);
    window.addEventListener("openbudget:session-revoked", requireSignIn);
    return () => {
      active = false;
      window.removeEventListener("openbudget:unauthorized", signedOut);
      window.removeEventListener("openbudget:session-revoked", requireSignIn);
    };
  }, [desktop, queryClient]);

  useEffect(() => {
    document.documentElement.dataset.theme = account?.preferences?.theme ?? localStorage.getItem("openbudget.theme") ?? "system";
    document.documentElement.lang = account?.preferences?.language ?? localStorage.getItem("openbudget.language") ?? "en";
    if (account?.preferences?.language) localStorage.setItem("openbudget.language", account.preferences.language);
  }, [account]);

  if (restoring) {
    return <p className="ob-loading" role="status">{localStorage.getItem("openbudget.language") === "ru" ? "Восстановление сеанса…" : "Restoring session…"}</p>;
  }
  if (!account || signingIn) return <>
    {desktop && account && <Button onPress={() => setSigningIn(false)}>{account.preferences.language === "ru" ? "Продолжить локально" : "Continue locally"}</Button>}
    <AuthPanel sessionRevoked={sessionRevoked} onAuthenticated={(next) => {
      setAccount(next);
      setSigningIn(false);
      setSessionRevoked(false);
    }} />
  </>;
  return <I18nProvider locale={account.preferences.language === "ru" ? "ru-RU" : "en-US"}>
    {!desktop && <UpdateNotice language={account.preferences.language} isBusy={isBusy} />}
    <BudgetDashboard key={account.id} account={account} onAccountChange={setAccount} onSignIn={() => setSigningIn(true)}
      onSignedOut={() => { if (desktop) void getAccount().then(setAccount).catch(() => setAccount(undefined)); else setAccount(undefined); }} />
  </I18nProvider>;
}
