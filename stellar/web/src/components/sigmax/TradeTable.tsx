import { Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatPrice, formatRelative, plural, shortAddress } from "@/lib/format";
import { tradeSignalLabel, tradeView } from "@/lib/leaders";
import type { CopiedTrade } from "@/lib/relay";
import { cn } from "@/lib/utils";

import { Amount } from "./Amount";
import { TxLink } from "./TxLink";

/**
 * Whose trades these are. `leader`: the trades every follower vault copied from one leader (a
 * Vault column links each vault). `vault`: one vault's own trades (no Vault column).
 */
export type TradePerspective = "leader" | "vault";

export interface TradeTableProps {
  /** Copied trades as the relay serves them (`GET /leaders/:address` or `/vaults/:vault/activity`), newest first. */
  trades: readonly CopiedTrade[];
  perspective: TradePerspective;
  /**
   * How many trades exist in all, when `trades` is only the latest of them (the relay serves a
   * leader's latest 50). Then the heading reads "Latest 50 of 218 copied trades"; "all" is said
   * only when every trade is in `trades`.
   */
  total?: number;
  /**
   * Rows shown before "Show N more", per layout: `wide` (the table, from 768 px) and `narrow` (the
   * phone list). Omit a value, or the whole option, to show every row in that layout.
   */
  initial?: { wide?: number; narrow?: number };
  /**
   * The signal each trade copied, as a short label ("Signal 12"), from its commitment, for trades
   * the relay sent without `signalSeq` (which always wins). Return undefined when not known; the
   * commitment's first characters show instead.
   */
  signalLabel?: (commitment: string) => string | undefined;
  /** The heading level and text. Defaults to an h2 that counts the trades ("Latest 50 of 218 copied trades"). */
  heading?: ReactNode;
  headingLevel?: 2 | 3;
  /** One sentence under the heading. */
  description?: ReactNode;
  /** Shown instead of the table when `trades` is empty. Defaults to one plain sentence. */
  empty?: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/** The heading text for `shown` of `total` copied trades: "Latest 50 of 218 copied trades", "3 copied trades". */
export function tradesHeading(shown: number, total = shown): string {
  if (total > shown) return `Latest ${shown.toLocaleString("en-US")} of ${plural(total, "copied trade")}`;
  return plural(shown, "copied trade");
}

/**
 * Copied trades, one way everywhere (leader profile and vault page): which signal and when, buy or
 * sell of which asset, paid and received, the price in "USDC per XLM", and the transaction. When
 * the pool's output is not known, "at least" the vault's floor shows, and the price is a bound.
 * A table from 768 px, a stacked list on phones. Presentational: the caller fetches and handles
 * loading, errors and indexing.
 */
export function TradeTable({
  trades,
  perspective,
  total,
  initial,
  signalLabel,
  heading,
  headingLevel = 2,
  description,
  empty,
  className,
  "data-testid": testId = "trade-table",
}: TradeTableProps) {
  const [expanded, setExpanded] = useState(false);
  const H = `h${headingLevel}` as const;
  const count = trades.length;
  const wide = expanded || initial?.wide === undefined ? count : Math.min(count, initial.wide);
  const narrow = expanded || initial?.narrow === undefined ? count : Math.min(count, initial.narrow);
  const all = total === undefined || total <= count;
  const headingText = heading ?? tradesHeading(count, total);
  const caption = `${typeof headingText === "string" ? headingText : "Copied trades"}, newest first`;
  const showVault = perspective === "leader";

  return (
    <section aria-labelledby={`${testId}-title`} className={cn("flex min-w-0 flex-col gap-4", className)} data-testid={testId}>
      <div className="flex flex-col gap-1">
        <H id={`${testId}-title`} className={headingLevel === 2 ? "text-xl font-semibold tracking-tight" : "text-base font-semibold"} data-testid={`${testId}-heading`}>
          {headingText}
        </H>
        {description && <p className="max-w-[65ch] text-sm text-muted-foreground">{description}</p>}
      </div>

      {count === 0 ? (
        (empty ?? <p className="text-sm text-muted-foreground">No copied trade yet.</p>)
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
            <Table>
              <TableCaption className="sr-only">{caption}</TableCaption>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className="pl-5">
                    Signal
                  </TableHead>
                  {showVault && <TableHead scope="col">Vault</TableHead>}
                  <TableHead scope="col">Trade</TableHead>
                  <TableHead scope="col" className="text-right">
                    Paid
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    Received
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    Price
                  </TableHead>
                  <TableHead scope="col" className="pr-5 text-right">
                    Transaction
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {trades.slice(0, wide).map((t) => (
                  <TableRow key={`${t.tx}-${t.vault}`} data-testid="trade-row">
                    <TableCell className="py-2.5 pl-5">
                      <div className="flex flex-col">
                        <SignalName commitment={t.signal} label={tradeSignalLabel(t, signalLabel)} />
                        <When at={t.at} className="text-xs" />
                      </div>
                    </TableCell>
                    {showVault && (
                      <TableCell>
                        <VaultLink vault={t.vault} />
                      </TableCell>
                    )}
                    <TableCell>
                      <Side t={t} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Amount value={t.amountIn} token={t.tokenIn} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Received t={t} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Price t={t} />
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <TxLink hash={t.tx} chars={4} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="flex flex-col gap-2 md:hidden" aria-label={caption}>
            {trades.slice(0, narrow).map((t) => (
              <li key={`${t.tx}-${t.vault}`} className="flex flex-col gap-1.5 rounded-xl border bg-card p-4 text-sm" data-testid="trade-item">
                <div className="flex items-baseline justify-between gap-3">
                  <Side t={t} />
                  <When at={t.at} />
                </div>
                <div className="flex flex-wrap items-baseline gap-x-1.5">
                  <Amount value={t.amountIn} token={t.tokenIn} />
                  <ArrowRightIcon aria-hidden="true" className="size-3.5 self-center text-muted-foreground" />
                  <span className="sr-only">for</span>
                  <Received t={t} />
                </div>
                <div className="text-muted-foreground">
                  <Price t={t} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-muted-foreground">
                  <span className="flex flex-wrap items-center gap-x-3">
                    <SignalName commitment={t.signal} label={tradeSignalLabel(t, signalLabel)} />
                    {showVault && (
                      <span>
                        Vault <VaultLink vault={t.vault} />
                      </span>
                    )}
                  </span>
                  <TxLink hash={t.tx} chars={4} />
                </div>
              </li>
            ))}
          </ul>

          <MoreButton
            count={count}
            wideLimit={initial?.wide}
            narrowLimit={initial?.narrow}
            all={all}
            expanded={expanded}
            onToggle={() => setExpanded((e) => !e)}
            data-testid="trades-more"
          />
        </>
      )}
    </section>
  );
}

/**
 * "Show 40 more" (or "Show all 12" when every item is here), worded for each layout, and only in
 * a layout that hides rows; "Show fewer" once open. Shared by the trade table and the profile's
 * signal list, so both lists say "all" only when the list is complete.
 */
export function MoreButton({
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

function When({ at, className }: { at: string; className?: string }) {
  return (
    <time dateTime={at} title={formatDateTime(at)} className={cn("whitespace-nowrap text-muted-foreground", className)}>
      {formatRelative(at)}
    </time>
  );
}

function SignalName({ commitment, label }: { commitment: string; label?: string }) {
  if (label) return <span className="whitespace-nowrap tabular-nums">{label}</span>;
  return (
    <span className="font-mono text-[0.9em] whitespace-nowrap" title={`Commitment ${commitment}`} translate="no">
      <span className="sr-only">Signal with commitment </span>
      {shortAddress(commitment, 4)}
    </span>
  );
}

function Side({ t }: { t: CopiedTrade }) {
  const v = tradeView(t);
  return (
    <span className="font-medium whitespace-nowrap">
      {v.side === "Swap" ? (
        <>
          {v.quote} <ArrowRightIcon aria-hidden="true" className="inline size-3.5 text-muted-foreground" />
          <span className="sr-only">to</span> {v.asset}
        </>
      ) : (
        `${v.side} ${v.asset}`
      )}
    </span>
  );
}

function Received({ t }: { t: CopiedTrade }) {
  if (t.amountOut !== null) return <Amount value={t.amountOut} token={t.tokenOut} />;
  return (
    <span className="whitespace-nowrap" title="The pool's exact output is not known; this is the least the vault accepted.">
      <span className="text-muted-foreground">at least </span>
      <Amount value={t.minOut} token={t.tokenOut} />
    </span>
  );
}

function Price({ t }: { t: CopiedTrade }) {
  const v = tradeView(t);
  if (v.price === null) return <span className="text-muted-foreground">Not known</span>;
  return (
    <span className="whitespace-nowrap tabular-nums">
      {v.bound !== "exact" && <span className="text-muted-foreground">{v.bound} </span>}
      {formatPrice(v.price, 4)}{" "}
      <span className="text-muted-foreground">
        {v.quote} per {v.asset}
      </span>
    </span>
  );
}

function VaultLink({ vault }: { vault: string }) {
  return (
    <Link
      to="/portfolio/$vault"
      params={{ vault }}
      className="font-mono text-[0.9em] underline-offset-4 hover:underline"
      translate="no"
      title={vault}
      aria-label={`Vault ${shortAddress(vault)}`}
    >
      {shortAddress(vault, 4)}
    </Link>
  );
}
