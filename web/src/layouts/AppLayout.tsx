import { Outlet, ScrollRestoration } from "react-router-dom";

export function AppLayout() {
  return <><div><Outlet /></div><ScrollRestoration /></>;
}
