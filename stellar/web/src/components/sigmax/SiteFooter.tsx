import { STATUS_LINE } from "@/lib/copy";
import { DEMO } from "@/lib/demo/flag";

import { SigmaxMark } from "./SigmaxMark";

/** The honest status line: where this runs and what is not done yet (in the demo build, that it is one). */
export function SiteFooter() {
  return (
    <footer className="mt-auto border-t">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted-foreground md:flex-row md:items-start md:justify-between">
        <div className="flex max-w-[65ch] gap-3">
          <SigmaxMark className="mt-0.5 size-5 shrink-0" />
          <p data-testid="footer-status">{DEMO ? "Demo build with illustrative data. The live app runs on Stellar Testnet." : STATUS_LINE}</p>
        </div>
      </div>
    </footer>
  );
}
