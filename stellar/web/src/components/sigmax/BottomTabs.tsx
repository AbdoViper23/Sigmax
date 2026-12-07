import { Link } from "@tanstack/react-router";

import { NAV_LINKS } from "./nav";

/** The four places to go, on phones: icon above a short label, 44 px tall at least. */
export function BottomTabs() {
  return (
    <nav aria-label="Main" data-testid="bottom-tabs">
      <ul className="grid grid-cols-4">
        {NAV_LINKS.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link
              to={to}
              className="flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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
