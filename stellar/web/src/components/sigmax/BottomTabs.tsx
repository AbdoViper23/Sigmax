import { Link } from "@tanstack/react-router";

import { useRoles } from "@/lib/queries";
import { useWallet } from "@/lib/wallet/context";

import { navLinksFor } from "./nav";

/**
 * The main places on phones, three to five by the viewer's roles (`navLinksFor`): icon above a
 * short label, 56 px tall, equal columns that fit five at 320 px without scrolling sideways.
 */
export function BottomTabs() {
  const links = navLinksFor(useRoles(useWallet().address).nav);
  return (
    <nav aria-label="Main" data-testid="bottom-tabs">
      <ul className="grid auto-cols-fr grid-flow-col">
        {links.map(({ to, label, icon: Icon }) => (
          <li key={to} className="min-w-0">
            <Link
              to={to}
              className="flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              activeProps={{ className: "text-primary hover:text-primary" }}
            >
              <Icon className="size-5" aria-hidden="true" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
