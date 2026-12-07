import { useRef, useState, type ReactNode } from "react";

import { MoreButton } from "@/components/sigmax/TradeTable";
import { TxLink } from "@/components/sigmax/TxLink";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { notCopied, reasonsLine, signalOutcome, signalReasons, signalScale, signalsHeading } from "@/lib/leaders";
import type { LeaderSignal } from "@/lib/relay";
import { cn } from "@/lib/utils";

const TONE = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;

/** Rows shown before "Show more": phones (below 768 px) and wider screens. */
const FIRST = { narrow: 3, wide: 10 } as const;

/** The id of a signal's row, for links that jump to it ("see Signal 7"). */
export const signalRowId = (seq: number) => `signal-${seq}`;

/**
 * The profile's memorable element: the leader's record as a ledger, newest first. Each signal is a
 * row with when it was committed, what vaults did with it, and its two public identifiers (the
 * Commitment and the Commit transaction, named as the studio names them). A bar shows the vaults
 * that copied it, scaled to the busiest signal shown; a signal nobody copied gets words, never an
 * empty bar, and the reasons vaults recorded where the relay ran it.
 *
 * No success rate (decision 4): a vault that skips a signal by its own rules has not missed it.
 * The heading says "Latest 20 of 26 signals" when `total` (the relay's `signalsTotal`, else the
 * leader's signal count) is more than the list holds, and "all" only when it is not.
 */
export function SignalList({ signals, total }: { signals: LeaderSignal[]; total?: number }) {
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const max = signalScale(signals);
  const anyZero = signals.some((s) => signalOutcome(s).zero);
  const anyReasons = signals.some((s) => signalReasons(s).length > 0);
  const missed = notCopied(signals);
  const all = total === undefined || total <= signals.length;

  /** Open the list if needed, then bring the signal's row into view and move focus to it. */
  const jumpTo = (seq: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    setExpanded(true);
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(`#${signalRowId(seq)}`);
      row?.scrollIntoView({ block: "center" });
      row?.focus({ preventScroll: true });
    });
  };

  return (
    <section aria-labelledby="signals-title" data-testid="signal-list" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="signals-title" className="text-xl font-semibold tracking-tight" data-testid="signals-heading">
          {signalsHeading(signals.length, total)}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground" data-testid="signals-lead">
          Each bar shows how many follower vaults copied that signal on-chain.
          {missed && (
            <>
              {" "}
              {missed.count === 1 ? "1 copy was" : `${missed.count} copies were`} not made, the latest on{" "}
              <a
                href={`#${signalRowId(missed.first.seq)}`}
                onClick={jumpTo(missed.first.seq)}
                className="font-medium whitespace-nowrap text-foreground underline underline-offset-4"
                data-testid="signals-jump"
              >
                Signal {missed.first.seq}
              </a>
              {signalReasons(missed.first).length > 0 ? ", which says why." : "."}
            </>
          )}
        </p>
      </div>
      <ol ref={listRef} className="flex flex-col divide-y rounded-xl border bg-card">
        {signals.map((s, i) => (
          <SignalRow
            key={s.commitment}
            signal={s}
            scale={max}
            className={cn(!expanded && i >= FIRST.narrow && "max-md:hidden", !expanded && i >= FIRST.wide && "md:hidden")}
          />
        ))}
      </ol>
      <MoreButton
        count={signals.length}
        wideLimit={FIRST.wide}
        narrowLimit={FIRST.narrow}
        all={all}
        expanded={expanded}
        onToggle={() => setExpanded((e) => !e)}
        data-testid="signals-more"
      />
      {anyZero && (
        <p className="max-w-[65ch] text-xs text-muted-foreground" data-testid="zero-copies-note">
          A signal can have no copies for several reasons: a vault skips a trade its own limits or balance rule out, which is the follower&apos;s
          setting and not a miss by the leader; no copy is made while the pool price is too far from the oracle price; no vault may have been following
          yet; or the copy service may have been down when it ran.
          {anyReasons && " Where Sigmax kept each vault's outcome, the signal's row says why."} The signal&apos;s contents stay sealed.
        </p>
      )}
    </section>
  );
}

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
  // The dots repeat the headline when every vault copied, so they show only beside a skip or failure.
  const showDots = o.known && o.parts.some((p) => p.label !== "copied");
  return (
    <li
      id={signalRowId(s.seq)}
      tabIndex={-1}
      className={cn(
        "grid scroll-mt-24 gap-x-6 gap-y-2 px-4 py-3.5 outline-none focus-visible:bg-muted/50 sm:grid-cols-[12.5rem_minmax(0,1fr)_auto] sm:items-center sm:px-5",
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
        <div className={cn("text-sm", o.zero && "text-muted-foreground")}>{o.headline}</div>
        {o.parts.length > 0 && (
          <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {o.parts.map((p) => (
              <div key={p.label} className={cn("h-full", TONE[p.tone])} style={{ width: `${(p.count / scale) * 100}%` }} />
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
