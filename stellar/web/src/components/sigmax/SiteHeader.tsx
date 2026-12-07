import { Link } from "@tanstack/react-router";
import { MenuIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

import { NetworkStatusPill } from "./NetworkStatusPill";
import { SigmaxMark } from "./SigmaxMark";
import { ThemeToggle } from "./ThemeToggle";
import { WalletButton } from "./WalletButton";

/** Primary navigation, in reading order: find a leader, your vaults, publish, verify. */
export const NAV_LINKS = [
  { to: "/leaders", label: "Leaders" },
  { to: "/portfolio", label: "Portfolio" },
  { to: "/studio", label: "Studio" },
  { to: "/network", label: "Network" },
] as const;

const linkClass = "rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
const activeClass = "bg-accent text-foreground";

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  return (
    // Nearly opaque, still blurred: at /70 the nav links lost AA contrast over the green primary
    // buttons scrolling beneath them; /90 keeps a hint of the page under the glass.
    <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/90">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:gap-6">
        <Link to="/" className="group flex items-center gap-2 rounded-md font-semibold tracking-tight" aria-label="Sigmax home">
          <SigmaxMark className="transition-transform duration-150 ease-out group-hover:scale-105" />
          <span>Sigmax</span>
        </Link>

        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV_LINKS.map((l) => (
            <Link key={l.to} to={l.to} className={linkClass} activeProps={{ className: activeClass }}>
              {l.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <NetworkStatusPill className="hidden lg:inline-flex" />
          <ThemeToggle />
          <WalletButton compact />

          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger
              render={<Button variant="ghost" size="icon" className="-mr-2 md:hidden" aria-label="Open menu" data-testid="mobile-menu" />}
            >
              <MenuIcon aria-hidden="true" />
            </SheetTrigger>
            <SheetContent side="right" className="w-[85vw] max-w-sm overscroll-contain">
              {/* Room on the right for the sheet's close button. */}
              <SheetHeader className="pr-16">
                <SheetTitle className="flex items-center gap-2">
                  <SigmaxMark /> Sigmax
                </SheetTitle>
                <SheetDescription>Confidential copy trading on Stellar.</SheetDescription>
              </SheetHeader>
              <nav aria-label="Main" className="flex flex-col gap-1 px-4">
                {NAV_LINKS.map((l) => (
                  <Link
                    key={l.to}
                    to={l.to}
                    onClick={() => setOpen(false)}
                    className="rounded-md px-3 py-2.5 text-base text-muted-foreground hover:bg-accent hover:text-foreground"
                    activeProps={{ className: activeClass }}
                  >
                    {l.label}
                  </Link>
                ))}
              </nav>
              <Separator />
              <div className="flex flex-col items-start gap-3 px-4">
                <WalletButton block inMenu />
                <NetworkStatusPill />
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
