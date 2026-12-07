import { Link } from "@tanstack/react-router";

import { useMediaQuery, NARROW } from "@/lib/media";
import { useRoles } from "@/lib/queries";
import { useWallet } from "@/lib/wallet/context";

import { navLinksFor } from "./nav";
import { NetworkStatusPill } from "./NetworkStatusPill";
import { SigmaxMark } from "./SigmaxMark";
import { ThemeToggle } from "./ThemeToggle";
import { WalletButton } from "./WalletButton";

const linkClass = "rounded-md px-2.5 py-1.5 lg:px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
const activeClass = "bg-accent text-foreground";

export function SiteHeader() {
  const narrow = useMediaQuery(NARROW);
  // The relay's answer; while it loads, this tab's last answer; otherwise the follower's links.
  const links = navLinksFor(useRoles(useWallet().address).nav);
  return (
    // Nearly opaque, still blurred: at /70 the nav links lost AA contrast over the green primary
    // buttons scrolling beneath them; /90 keeps a hint of the page under the glass.
    <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/90">
      {/* Tighter from 768 to 1023 px, so five links (an admin who leads) fit beside the wallet button. */}
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:gap-6 md:gap-3 lg:gap-6">
        <Link to="/" className="group flex items-center gap-2 rounded-md font-semibold tracking-tight" aria-label="Sigmax home">
          <SigmaxMark className="transition-transform duration-150 ease-out group-hover:scale-105" />
          <span className="max-[22rem]:sr-only">Sigmax</span>
        </Link>

        {!narrow && (
          <nav aria-label="Main" className="flex items-center gap-1">
            {links.map((l) => (
              <Link key={l.to} to={l.to} className={linkClass} activeProps={{ className: activeClass }}>
                {l.label}
              </Link>
            ))}
          </nav>
        )}

        <div className="ml-auto flex items-center gap-2">
          <NetworkStatusPill compact="below-lg" />
          <ThemeToggle />
          <WalletButton compact />

        </div>
      </div>
    </header>
  );
}
