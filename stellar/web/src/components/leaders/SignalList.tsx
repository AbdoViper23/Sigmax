import { useState, type ReactNode } from "react";

import { TxLink } from "@/components/sigmax/TxLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { copyRate, plainPercent, signalOutcome, signalScale } from "@/lib/leaders";
import type { LeaderSignal } from "@/lib/relay";
import { cn } from "@/lib/utils";

const TONE = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;

/** Rows shown before "Show all": phones (below 768 px) and wider screens. */
const FIRST = { narrow: 3, wide: 10 } as const;

/**
 * The profile's memorable element: the leader's record as a ledger, newest first. Each signal is a
 * row with when it was committed, what vaults did with it, and its two public identifiers (the
 * Commitment and the Commit transaction, named as the studio names them). A bar shows the vaults
 * that copied it, scaled to the busiest signal shown; a signal nobody copied gets words, never an
 * empty bar, and one footnote lists what can cause that.
 */
export function SignalList({ signals }: { signals: LeaderSignal[] }) {
  const [expanded, setExpanded] = useState(false);
  const max = signalScale(signals);
  const rate = copyRate(signals);
  const anyZero = signals.some((s) => signalOutcome(s).zero);
  const hiddenNarrow = Math.max(0, signals.length - FIRST.narrow);
  const hiddenWide = Math.max(0, signals.length - FIRST.wide);
  return (
    <section aria-labelledby="signals-title" data-testid="signal-list" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="signals-title" className="text-xl font-semibold tracking-tight">
          Recent signals
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          {rate ? (
            <>
              Share of copies that went through: <span className="font-medium text-foreground tabular-nums">{plainPercent(rate.ratio)}</span> ({rate.submitted}{" "}
              of {rate.total} vault copies), over the {rate.signals === 1 ? "signal" : `${rate.signals} signals`} this relay ran itself.
            </>
          ) : (
            "Each bar shows how many follower vaults copied that signal on-chain. A success rate is not shown yet."
          )}
        </p>
      </div>
      <ol className="flex flex-col divide-y rounded-xl border bg-card">
        {signals.map((s, i) => (
          <SignalRow
            key={s.commitment}
            signal={s}
            scale={max}
            className={cn(!expanded && i >= FIRST.narrow && "max-md:hidden", !expanded && i >= FIRST.wide && "md:hidden")}
          />
        ))}
      </ol>
      {(hiddenNarrow > 0 || hiddenWide > 0) && (
        <Button
          variant="outline"
          className={cn("self-start", hiddenWide === 0 && "md:hidden")}
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          data-testid="signals-more"
        >
          {expanded ? "Show fewer" : `Show all ${signals.length} signals`}
        </Button>
      )}
      {anyZero && (
        <p className="max-w-[65ch] text-xs text-muted-foreground" data-testid="zero-copies-note">
          A signal with no copies has several possible causes: a vault skips a signal outside its limits or price band, or when it holds
          nothing to trade; no vault may have been following yet; or the copy service may have been down when it ran. Per-vault reasons are known only
          for signals this relay ran itself; the signal&apos;s contents stay sealed.
        </p>
      )}
    </section>
  );
}

/**
 * One signal: "Signal N" with when it was committed (and an Entry or Close badge where that is
 * known, as in the studio), its outcome line and bar, then its Commitment and Commit transaction.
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
  /** Optional line under the time (the studio's entry status: Open, Closed, Close skipped). */
  status?: ReactNode;
  className?: string;
}) {
  const o = signalOutcome(s);
  return (
    <li
      className={cn("grid gap-x-6 gap-y-2 px-4 py-3.5 sm:grid-cols-[10.5rem_minmax(0,1fr)_auto] sm:items-center sm:px-5", className)}
      data-testid="signal-row"
      data-copies={s.vaults.submitted}
    >
      <div>
        <div className="flex items-center gap-2 font-medium tabular-nums">
          Signal {s.seq}
          {kind && <Badge variant="outline">{kind === "entry" ? "Entry" : "Close"}</Badge>}
        </div>
        <time dateTime={s.committedAt} title={formatDateTime(s.committedAt)} className="text-sm text-muted-foreground">
          Committed {formatRelative(s.committedAt)}
        </time>
        {status && <div className="mt-1">{status}</div>}
      </div>
      <div className="min-w-0">
        <div className={cn("text-sm", o.zero && "text-muted-foreground")}>{o.headline}</div>
        {o.parts.length > 0 && (
          <>
            <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              {o.parts.map((p) => (
                <div key={p.label} className={cn("h-full", TONE[p.tone])} style={{ width: `${(p.count / scale) * 100}%` }} />
              ))}
            </div>
            {o.known && (
              <ul className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-muted-foreground tabular-nums">
                {o.parts.map((p) => (
                  <li key={p.label} className="flex items-center gap-1.5">
                    <span className={cn("size-1.5 rounded-full", TONE[p.tone])} aria-hidden="true" />
                    {p.count} {p.label}
                  </li>
                ))}
              </ul>
            )}
          </>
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
