import type { CSSProperties } from "react";
import wallet from "../assets/icons/AccountBalanceWalletOutlined.svg";
import overview from "../assets/icons/DashboardRounded.svg";
import records from "../assets/icons/ReceiptLongRounded.svg";
import settings from "../assets/icons/SettingsRounded.svg";
import back from "../assets/icons/ArrowBackRounded.svg";
import folder from "../assets/icons/FolderRounded.svg";
import more from "../assets/icons/MoreHorizRounded.svg";

const icons = { wallet, overview, records, settings, back, folder, more };
export type NavigationIconName = keyof typeof icons;

export function NavigationIcon({ name }: { name: NavigationIconName }) {
  return <span aria-hidden="true" className="ob-nav-icon" style={{ "--ob-icon": `url("${icons[name]}")` } as CSSProperties} />;
}
