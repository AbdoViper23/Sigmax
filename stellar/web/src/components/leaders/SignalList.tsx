import type { ReactNode } from "react";

import { TxLink } from "@/components/sigmax/TxLink";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { reasonsLine, rowScale, signalOutcome } from "@/lib/leaders";
import type { LeaderSignal } from "@/lib/relay";
import { cn } from "@/lib/utils";

const TONE = { success: "bg-success", neutral: "bg-muted-foreground/40", warning: "bg-warning", danger: "bg-danger" } as const;

/** The id of a signal's row. */
const signalRowId = (seq: number) => `signal-${seq}`;

/**
 * One signal: "Signal N" with when it was committed (and an Entry or Close badge where that is
 * known, as in the studio), its outcome line and bar, why vaults did not copy it (when the relay
 * recorded reasons), then its Commitment and Commit transaction.
 */
export function SignalRow({
  signal: s,
  scale,
  kind,
  status,
  className,
}: {
  signal: LeaderSignal;
  scale: number;
  kind?: "entry" | "close";
  /** Optional line under the time (for example the studio's close outcome). */
  status?: ReactNode;
  className?: string;
}) {
  const o = signalOutcome(s);
  const reasons = reasonsLine(s);
  const width = rowScale(s, scale);
  // The dots repeat the headline when every vault copied, so they show only beside a skip or failure.
  const showDots = o.known && o.parts.some((p) => p.tone === "warning" || p.tone === "danger");
  return (
    <li
      id={signalRowId(s.seq)}
      tabIndex={-1}
      className={cn(
        "grid scroll-mt-24 gap-x-6 gap-y-2 px-4 py-3.5 outline-none transition-colors duration-500 target:bg-muted/50 target:shadow-[inset_3px_0_0_var(--color-primary)] focus-visible:bg-muted/50 focus-visible:shadow-[inset_3px_0_0_var(--color-primary)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none sm:grid-cols-[12.5rem_minmax(0,1fr)_auto] sm:items-center sm:px-5",
        className,
      )}
      data-testid="signal-row"
      data-copies={s.vaults.submitted}
    >
      <div>
        <div className="flex items-center gap-2 font-medium tabular-nums">
          Signal {s.seq}
          {kind && <Badge variant="outline">{kind === "entry" ? "Entry" : "Close"}</Badge>}
        </div>
        <time dateTime={s.committedAt} title={formatDateTime(s.committedAt)} className="text-sm whitespace-nowrap text-muted-foreground">
          Committed {formatRelative(s.committedAt)}
        </time>
        {status && <div className="mt-1">{status}</div>}
      </div>
      <div className="min-w-0">
        {/* "on-chain" never breaks at its hyphen in a narrow column. */}
        <div className={cn("text-sm", o.zero && "text-muted-foreground")}>{o.headline.replace("on-chain", "on\u2011chain")}</div>
        {o.parts.length > 0 && (
          <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {o.parts.map((p) => (
              <div key={p.label} className={cn("h-full", TONE[p.tone])} style={{ width: `${Math.min(100, (p.count / width) * 100)}%` }} />
            ))}
          </div>
        )}
        {showDots && (
          <ul className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-muted-foreground tabular-nums">
            {o.parts.map((p) => (
              <li key={p.label} className="flex items-center gap-1.5">
                <span className={cn("size-1.5 rounded-full", TONE[p.tone])} aria-hidden="true" />
                {p.count} {p.label}
              </li>
            ))}
          </ul>
        )}
        {reasons && (
          <p className="mt-1.5 text-xs text-muted-foreground" data-testid="signal-reasons">
            {reasons}
          </p>
        )}
      </div>
      <dl className="grid grid-cols-[auto_auto] justify-start gap-x-3 gap-y-0.5 text-sm sm:justify-end">
        <dt className="text-muted-foreground">Commitment</dt>
        <dd className="font-mono text-[0.9em]" translate="no" title={s.commitment}>
          {shortAddress(s.commitment, 4)}
        </dd>
        <dt className="text-muted-foreground">Commit transaction</dt>
        <dd>
          <TxLink hash={s.tx} chars={4} />
        </dd>
      </dl>
    </li>
  );
}
