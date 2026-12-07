import { signalStrip } from "@/lib/leaders";
import type { LeaderSignal } from "@/lib/relay";
import { cn } from "@/lib/utils";

/** One small square per signal, oldest first; the legend says what the two fills mean. */
export function SignalStrip({ signals }: { signals: LeaderSignal[] }) {
  const cells = signalStrip(signals);
  if (cells.length === 0) return null;
  return (
    <div data-testid="signal-strip" className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <div aria-hidden="true" className="flex min-w-0 flex-wrap gap-1">
        {cells.map((c) => (
          <span key={c.seq} className={cn("size-2 rounded-[2px]", c.copied ? "bg-primary" : "border bg-muted")} />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-[2px] bg-primary" />
          copied by at least one vault
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-[2px] border bg-muted" />
          no copy
        </li>
      </ul>
    </div>
  );
}
