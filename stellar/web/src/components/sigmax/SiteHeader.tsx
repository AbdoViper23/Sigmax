import { Link } from "@tanstack/react-router";
import { MenuIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

import { NetworkStatusPill } from "./NetworkStatusPill";
import { SigmaxMark } from "./SigmaxMark";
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
    <header className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4">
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
          <div className="hidden sm:block">
            <WalletButton />
          </div>

          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger
              render={<Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu" data-testid="mobile-menu" />}
            >
              <MenuIcon aria-hidden="true" />
            </SheetTrigger>
            <SheetContent side="right" className="w-[85vw] max-w-sm overscroll-contain">
              <SheetHeader>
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
                <WalletButton block />
                <NetworkStatusPill />
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
