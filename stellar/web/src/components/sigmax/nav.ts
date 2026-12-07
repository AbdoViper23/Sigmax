import { SendIcon, ShieldCheckIcon, UserCogIcon, UsersIcon, WalletIcon, type LucideIcon } from "lucide-react";

export interface NavLink {
  to: string;
  label: string;
  icon: LucideIcon;
}

const LEADERS: NavLink = { to: "/leaders", label: "Leaders", icon: UsersIcon };
const PORTFOLIO: NavLink = { to: "/portfolio", label: "Portfolio", icon: WalletIcon };
const STUDIO: NavLink = { to: "/studio", label: "Studio", icon: SendIcon };
const NETWORK: NavLink = { to: "/network", label: "Network", icon: ShieldCheckIcon };
const ADMIN: NavLink = { to: "/admin", label: "Admin", icon: UserCogIcon };

/**
 * Primary navigation for a viewer's roles (`useRoles`), in reading order: find a leader, your
 * vaults, publish (approved leaders only), verify, then the admin's page (admin only).
 */
export function navLinksFor(roles: { leader: boolean; admin: boolean }): readonly NavLink[] {
  return [LEADERS, PORTFOLIO, ...(roles.leader ? [STUDIO] : []), NETWORK, ...(roles.admin ? [ADMIN] : [])];
}

/** The navigation as a constant, for code that has no roles: the follower's links (no Studio, no Admin). */
export const NAV_LINKS: readonly NavLink[] = navLinksFor({ leader: false, admin: false });
