import { CircularProgress, Stack } from "@mui/material";
import { useEffect, useState } from "react";

import { restoreSession } from "../api/client";
import type { Account } from "../api/client";
import { AuthPanel } from "../features/auth/AuthPanel";
import { BudgetDashboard } from "../features/budget/BudgetDashboard";

export function HomePage() {
  const [account, setAccount] = useState<Account>();
  const [restoring, setRestoring] = useState(true);

  useEffect(() => {
    let active = true;
    void restoreSession()
      .then((restored) => {
        if (active) setAccount(restored);
      })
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

  if (restoring) {
    return <Stack alignItems="center" py={10}><CircularProgress aria-label="Restoring session" /></Stack>;
  }
  if (!account) return <AuthPanel onAuthenticated={setAccount} />;
  return <BudgetDashboard account={account} onAccountChange={setAccount} onSignedOut={() => setAccount(undefined)} />;
}
