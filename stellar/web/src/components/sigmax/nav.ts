import { SendIcon, ShieldCheckIcon, UsersIcon, WalletIcon, type LucideIcon } from "lucide-react";

/** Primary navigation, in reading order: find a leader, your vaults, publish, verify. */
export const NAV_LINKS: readonly { to: string; label: string; icon: LucideIcon }[] = [
  { to: "/leaders", label: "Leaders", icon: UsersIcon },
  { to: "/portfolio", label: "Portfolio", icon: WalletIcon },
  { to: "/studio", label: "Studio", icon: SendIcon },
  { to: "/network", label: "Network", icon: ShieldCheckIcon },
];
