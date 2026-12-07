import { Link, useLocation } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { TxLink } from "@/components/sigmax/TxLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { notCopied, reasonsLine, rowScale, signalOutcome, signalReasons, signalScale, signalsHeading } from "@/lib/leaders";
import type { LeaderSignal } from "@/lib/relay";
import { cn } from "@/lib/utils";

const TONE = { success: "bg-success", neutral: "bg-muted-foreground/40", warning: "bg-warning", danger: "bg-danger" } as const;

/** Rows shown before "Show more": phones (below 768 px) and wider screens. */
const FIRST = { narrow: 3, wide: 10 } as const;

/** The id of a signal's row, for links that jump to it ("see Signal 7"). */
export const signalRowId = (seq: number) => `signal-${seq}`;

/**
 * A link from a finished trade to its signal's row on the profile's Signals tab: the URL carries
 * `tab=signals` and the row's id as its hash, and `SignalList` brings the row into view and focus.
 * `children` default "Signal N".
 */
export function SignalJumpLink({ address, seq, children, className }: { address: string; seq: number; children?: ReactNode; className?: string }) {
  return (
    <Link
      to="/leaders/$address"
      params={{ address }}
      search={{ tab: "signals" }}
      hash={signalRowId(seq)}
      resetScroll={false}
      hashScrollIntoView={false}
      className={cn("font-medium text-foreground underline underline-offset-4", className)}
      data-testid="signal-jump-link"
    >
      {children ?? `Signal ${seq}`}
    </Link>
  );
}

/**
 * The profile's memorable element: the leader's record as a ledger, newest first. Each signal is a
 * row with when it was committed, what vaults did with it, and its two public identifiers (the
 * Commitment and the Commit transaction, named as the studio names them). A bar shows the vaults
 * that copied it, scaled to the busiest signal shown; a signal nobody copied gets words, never an
 * empty bar, and the reasons vaults recorded where the relay ran it.
 *
 * No success rate (decision 4): a vault that skips a signal by its own rules has not missed it.
 * The heading is `heading` when given (the profile says "Latest signals" or "All signals"; its
 * Signals tab's badge owns the count), else counted ("Latest 20 of 26 signals"). `total` (the
 * relay's `signalsTotal`, else the leader's signal count) decides whether "Show all" may be said.
 */
export function SignalList({
  signals,
  total,
  heading,
}: {
  signals: LeaderSignal[];
  total?: number;
  /** Replaces the counted heading ("Latest 20 of 26 signals"), for a page that shows the count elsewhere. */
  heading?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const max = signalScale(signals);
  const anyZero = signals.some((s) => signalOutcome(s).zero);
  const anyReasons = signals.some((s) => signalReasons(s, { heldNone: false }).length > 0);
  const missed = notCopied(signals);
  const all = total === undefined || total <= signals.length;

  const [marked, setMarked] = useState<number | null>(null);
  /** The row to bring into view once the list has rendered it unfolded. */
  const [target, setTarget] = useState<number | null>(null);

  /** Open the list if needed, then bring the signal's row into view, move focus to it and mark it. */
  const jump = useCallback((seq: number) => {
    setExpanded(true);
    setMarked(seq);
    setTarget(seq);
  }, []);
  const jumpTo = (seq: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    jump(seq);
  };

  useEffect(() => {
    if (target === null || !expanded) return;
    const row = listRef.current?.querySelector<HTMLElement>(`#${signalRowId(target)}`);
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row?.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
    row?.focus({ preventScroll: true });
    setTarget(null);
  }, [target, expanded]);

  // Arriving with one of its rows in the URL's hash (a finished trade's signal link, or a shared
  // link): jump to it, on mount and whenever the hash names another of its rows.
  // A refetch of the list does not jump again.
  const hash = useLocation({ select: (l) => l.hash });
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (hash === handled.current) return;
    const seq = signals.find((s) => signalRowId(s.seq) === hash)?.seq;
    if (seq === undefined) return;
    handled.current = hash;
    jump(seq);
  }, [hash, signals, jump]);

  // The mark fades after a few seconds.
  useEffect(() => {
    if (marked === null) return;
    const t = setTimeout(() => setMarked(null), 2_500);
    return () => clearTimeout(t);
  }, [marked]);

  return (
    <section aria-labelledby="signals-title" data-testid="signal-list" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="signals-title" className="text-xl font-semibold tracking-tight" data-testid="signals-heading">
          {heading ?? signalsHeading(signals.length, total)}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground" data-testid="signals-lead">
          Each bar shows how many follower vaults copied that signal on-chain.
          {missed && (
            <>
              {" "}
              {missed.count === 1 ? "1 copy was not made, on" : `${missed.count} copies were not made, the latest on`}{" "}
              <a
                href={`#${signalRowId(missed.first.seq)}`}
                onClick={jumpTo(missed.first.seq)}
                className="font-medium whitespace-nowrap text-foreground underline underline-offset-4"
                data-testid="signals-jump"
              >
                Signal {missed.first.seq}
              </a>
              {signalReasons(missed.first, { heldNone: false }).length > 0 ? ", which says why." : "."}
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
            marked={marked === s.seq}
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
        <Collapsible className="flex flex-col gap-2" data-testid="zero-copies-note">
          <CollapsibleTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                className="group -ml-2.5 h-auto min-h-8 max-w-full self-start text-left text-sm font-normal whitespace-normal text-muted-foreground"
                data-testid="zero-copies-toggle"
              />
            }
          >
            Why a signal can have no copies
            <ChevronDownIcon data-icon="inline-end" aria-hidden="true" className="transition-transform group-data-[panel-open]:rotate-180 motion-reduce:transition-none" />
          </CollapsibleTrigger>
          <CollapsibleContent hiddenUntilFound>
            <p className="max-w-[65ch] text-xs text-muted-foreground">
              A signal can have no copies for several reasons: a vault skips a trade its own limits or balance rule out, which is the follower&apos;s
              setting and not a miss by the leader; no copy is made while the pool price is too far from the oracle price; no vault may have been
              following yet; or the copy service may have been down when it ran.
              {anyReasons && " Where Sigmax kept each vault's outcome, the signal's row says why."} The signal&apos;s contents stay sealed.
            </p>
          </CollapsibleContent>
        </Collapsible>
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
  marked = false,
  className,
}: {
  signal: LeaderSignal;
  /** Briefly marked after a jump to it. */
  marked?: boolean;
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
        // A left bar and a muted wash: links in the row keep their contrast.
        marked && "bg-muted/50 shadow-[inset_3px_0_0_var(--color-primary)]",
        className,
      )}
      data-testid="signal-row"
      data-marked={marked || undefined}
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

/**
 * "Show 40 more" (or "Show all 12" when every item is here), worded for each layout, and only in
 * a layout that hides rows; "Show fewer" once open. Says "all" only when the list is complete.
 */
function MoreButton({
  count,
  wideLimit,
  narrowLimit,
  all,
  expanded,
  onToggle,
  "data-testid": testId,
}: {
  count: number;
  wideLimit?: number;
  narrowLimit?: number;
  /** Every item exists in the list (none left on the relay). */
  all: boolean;
  expanded: boolean;
  onToggle: () => void;
  "data-testid"?: string;
}) {
  const hiddenWide = wideLimit === undefined ? 0 : Math.max(0, count - wideLimit);
  const hiddenNarrow = narrowLimit === undefined ? 0 : Math.max(0, count - narrowLimit);
  if (hiddenWide === 0 && hiddenNarrow === 0) return null;
  const more = (n: number) => (all ? `Show all ${count.toLocaleString("en-US")}` : `Show ${n.toLocaleString("en-US")} more`);
  return (
    <Button
      variant="outline"
      className={cn("self-start", hiddenWide === 0 && "md:hidden", hiddenNarrow === 0 && "max-md:hidden")}
      onClick={onToggle}
      aria-expanded={expanded}
      data-testid={testId}
    >
      {expanded ? (
        "Show fewer"
      ) : (
        <>
          <span className="md:hidden">{more(hiddenNarrow)}</span>
          <span className="max-md:hidden">{more(hiddenWide)}</span>
        </>
      )}
    </Button>
  );
}
