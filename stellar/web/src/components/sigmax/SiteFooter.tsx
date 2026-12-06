import { Link } from "@tanstack/react-router";

import { STATUS_LINE } from "@/lib/copy";

import { SigmaxMark } from "./SigmaxMark";

/** The honest status line: where this runs and what is not done yet. */
export function SiteFooter() {
  return (
    <footer className="mt-auto border-t">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted-foreground md:flex-row md:items-start md:justify-between">
        <div className="flex max-w-[65ch] gap-3">
          <SigmaxMark className="mt-0.5 size-5 shrink-0" />
          <p data-testid="footer-status">{STATUS_LINE}</p>
        </div>
        <nav aria-label="Footer" className="flex gap-4">
          <Link to="/network" className="underline-offset-4 hover:text-foreground hover:underline">
            Network
          </Link>
          <Link to="/leaders" className="underline-offset-4 hover:text-foreground hover:underline">
            Leaders
          </Link>
        </nav>
      </div>
    </footer>
  );
}
