import { ArrowRightIcon, ChevronDownIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { TxLink } from "@/components/sigmax/TxLink";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { plural } from "@/lib/format";
import { useContainerWide } from "@/lib/media";
import {
  assetSymbol,
  endedByFollowersLine,
  entriesLabel,
  finishedHeading,
  fundingSymbol,
  heldFor,
  historySummary,
  isVaultPosition,
  isWalletExit,
  POSITIONS_LIMIT,
  signalName,
  splitFinished,
  tradeSpan,
  type AnyPosition,
  type LeaderPosition,
  type VaultPosition,
} from "@/lib/positions";
import { cn } from "@/lib/utils";

import { DateText, PriceText, ResultText } from "./parts";
import { NoFinishedTrades } from "./PositionStates";

/** `leader`: one leader's finished trades across follower vaults (a Vaults column). `vault`: one vault's (transaction links). */
export type FinishedPerspective = "leader" | "vault";

export interface FinishedTradesTableProps {
  /**
   * Closed positions as the relay serves them (`?state=closed`): a vault's newest closed first; a
   * leader's signal-ended first, then followers-ended, each newest closed first. Open ones are ignored.
   */
  positions: readonly AnyPosition[];
  perspective: FinishedPerspective;
  /**
   * The heading. Default: an h2 counting the trades ("3 finished trades", "Latest 200 finished
   * trades" when the relay's page is full). `null`: no heading, for a table inside a titled card;
   * then `label` names the table for screen readers.
   */
  heading?: ReactNode | null;
  headingLevel?: 2 | 3;
  /** The table's accessible name when `heading` is null (default "Finished trades"). */
  label?: string;
  /** One sentence under the heading. */
  description?: ReactNode;
  /** An info button beside the heading (a `Hint`), for an explanation too long to show. */
  hint?: ReactNode;
  /** Shown instead of the table when there is no finished trade. Default: a compact `NoFinishedTrades`. */
  empty?: ReactNode;
  /** Rows shown before "Show N more", per layout (`wide`: the table; `narrow`: the stacked list). Default all. */
  initial?: { wide?: number; narrow?: number };
  /** The relay's page size; a full page is said as "Latest N". Default 200. */
  limit?: number;
  /**
   * Leader perspective: how a signal number is shown under its trade, for example a link that jumps
   * to the signal's row on the profile. Default: the number as text.
   */
  renderSignal?: (seq: number) => ReactNode;
  /**
   * Leader perspective: each trade and its result only, for the public profile. No Vaults column,
   * no vault count, and no fold of the trades followers ended on their own.
   */
  resultsOnly?: boolean;
  className?: string;
  "data-testid"?: string;
}

/**
 * Finished trades only (opened, then fully exited): asset and entries, when it opened and
 * finished, the average entry and exit prices (chain-proven: from the pool's fills), the realized
 * result (a tinted pill, the most visible figure of each trade), and what proves it: the signals (leader) or every transaction (vault). A trade the owner
 * ended with Exit now reads "Exited: sold from your wallet" with its result; one the owner withdrew
 * and kept reads "Withdrawn, kept in the wallet". A table once its container is 42rem wide (the
 * profile's and the vault page's main column on a desktop), a stacked list below: one layout is
 * mounted, chosen by the measured width (`useContainerWide`). Presentational:
 * the caller fetches, and handles loading, errors and indexing (`PositionsBoundary`).
 *
 * Leader perspective (round 4, decision 5): only trades a close signal ended are the leader's
 * finished trades (`splitFinished`); those that ended only because every follower exited on their
 * own are left out of the list and its count, and named in one collapsed line under it
 * (`[data-testid="ended-by-followers"]`), never with a result for the leader.
 *
 * Root: `section[data-testid]` (default "finished-trades"); one count line above the trades
 * (`[data-testid="history-summary"]`, "4 trades · 3 won · 1 lost"); rows `[data-testid="finished-row"]`
 * (table) or `[data-testid="finished-item"]` (list), each with `data-result` on the result.
 */
export function FinishedTradesTable({
  positions,
  perspective,
  heading,
  headingLevel = 2,
  label = "Finished trades",
  description,
  hint,
  empty,
  initial,
  limit = POSITIONS_LIMIT,
  renderSignal,
  resultsOnly = false,
  className,
  "data-testid": testId = "finished-trades",
}: FinishedTradesTableProps) {
  const [expanded, setExpanded] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const tableLayout = useContainerWide(rootRef);
  const split = perspective === "leader" ? splitFinished(positions.filter((p): p is LeaderPosition => !isVaultPosition(p))) : null;
  const rows: AnyPosition[] = split ? split.bySignal : positions.filter((p) => p.state === "closed");
  const byFollowers = resultsOnly ? [] : (split?.byFollowers ?? []);
  const count = rows.length;
  const H = `h${headingLevel}` as const;
  const headingText = heading === undefined ? finishedHeading(count, limit) : heading;
  const name = typeof headingText === "string" ? headingText : label;
  /** Rows the mounted layout shows before "Show N more" (the button toggles the rest). */
  const first = tableLayout ? initial?.wide : initial?.narrow;
  const cut = first !== undefined && first < count;
  const shown = expanded || !cut ? count : first;
  const showVaults = perspective === "leader" && !resultsOnly;
  /** The last column: a vault's transactions, or a leader's vault counts; none when results only. */
  const lastColumn = perspective === "vault" || showVaults;

  const title = (
    <H id={`${testId}-title`} className={headingLevel === 2 ? "text-xl font-semibold tracking-tight" : "text-base font-semibold"} data-testid={`${testId}-heading`}>
      {headingText}
    </H>
  );

  return (
    <section
      ref={rootRef}
      aria-labelledby={headingText !== null ? `${testId}-title` : undefined}
      aria-label={headingText === null ? label : undefined}
      className={cn("@container flex min-w-0 flex-col gap-4", className)}
      data-testid={testId}
    >
      {(headingText !== null || description) && (
        <div className="flex flex-col gap-1">
          {headingText !== null &&
            (hint ? (
              <div className="flex items-center gap-1">
                {title}
                {hint}
              </div>
            ) : (
              title
            ))}
          {description && <div className="max-w-[65ch] text-sm text-muted-foreground">{description}</div>}
        </div>
      )}

      {count === 0 ? (
        <>
          {empty ?? <NoFinishedTrades compact />}
          {byFollowers.length > 0 && <EndedByFollowers positions={byFollowers} renderSignal={renderSignal} />}
        </>
      ) : (
        <>
          <p className="text-sm font-medium tabular-nums" data-testid="history-summary">
            {historySummary(rows)}
          </p>
          {tableLayout ? (
            <div className="overflow-hidden rounded-xl border bg-card">
              <Table>
                <TableCaption className="sr-only">{name}, newest first</TableCaption>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead scope="col" className="pl-5">
                      Trade
                    </TableHead>
                    <TableHead scope="col">Opened, finished</TableHead>
                    <TableHead scope="col" className="text-right">
                      Avg entry
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      Avg exit
                    </TableHead>
                    <TableHead scope="col" className={cn("text-right", !lastColumn && "pr-5")}>
                      Result
                    </TableHead>
                    {lastColumn && (
                      <TableHead scope="col" className="pr-5 text-right">
                        {showVaults ? "Vaults" : "Transactions"}
                      </TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.slice(0, shown).map((p) => (
                    <TableRow key={p.id} data-testid="finished-row" data-asset={assetSymbol(p)} className="align-top">
                      <TableHead scope="row" className="py-2.5 pl-5 font-normal whitespace-normal">
                        <div className="flex flex-col">
                          <span className="font-medium">{assetSymbol(p)}</span>
                          <span className="text-xs whitespace-nowrap text-muted-foreground">{entriesLabel(p.entries.length)}</span>
                          {!isVaultPosition(p) && <SignalsLine position={p} renderSignal={renderSignal} />}
                        </div>
                      </TableHead>
                      <TableCell className="py-2.5 text-muted-foreground">
                        <Dates position={p} />
                      </TableCell>
                      <TableCell className="py-2.5 text-right text-muted-foreground">
                        <PriceCell price={p.avgEntryPrice} position={p} />
                      </TableCell>
                      <TableCell className="py-2.5 text-right text-muted-foreground">
                        <PriceCell price={p.avgExitPrice} position={p} />
                      </TableCell>
                      <TableCell className={cn("py-2 text-right whitespace-normal", !lastColumn && "pr-5")}>
                        <ResultText position={p} pill />
                      </TableCell>
                      {lastColumn && (
                        <TableCell className="py-2.5 pr-5 text-right whitespace-normal">
                          {isVaultPosition(p) ? <TxLinks position={p} /> : <span className="tabular-nums">{p.vaults}</span>}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <ul className="flex flex-col gap-2" aria-label={`${name}, newest first`}>
              {rows.slice(0, shown).map((p) => (
                <li key={p.id} className="flex flex-col gap-1.5 rounded-xl border bg-card p-4 text-sm" data-testid="finished-item" data-asset={assetSymbol(p)}>
                  <div className="flex items-start justify-between gap-3">
                    <span className="font-medium">
                      {assetSymbol(p)} <span className="font-normal text-muted-foreground">· {entriesLabel(p.entries.length)}</span>
                    </span>
                    <span className="text-right">
                      <ResultText position={p} pill />
                    </span>
                  </div>
                  <div className="text-muted-foreground">
                    <Dates position={p} inline />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
                    <span>Entry</span>
                    <PriceText price={p.avgEntryPrice} position={p} />
                    <ArrowRightIcon aria-hidden="true" className="size-3" />
                    <span>exit</span>
                    <PriceText price={p.avgExitPrice} position={p} />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-muted-foreground">
                    {isVaultPosition(p) ? (
                      <TxLinks position={p} align="start" />
                    ) : (
                      <>
                        {showVaults && <span>{plural(p.vaults, "vault")}</span>}
                        <SignalsLine position={p} renderSignal={renderSignal} />
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {cut && (
            <Button variant="outline" className="self-start" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded} data-testid={`${testId}-more`}>
              {expanded ? "Show fewer" : moreText(count - shown, count, count < limit)}
            </Button>
          )}
          {byFollowers.length > 0 && <EndedByFollowers positions={byFollowers} renderSignal={renderSignal} />}
        </>
      )}
    </section>
  );
}

/**
 * The leader's trades that ended only because every follower exited on their own: one collapsed
 * line, opened on demand, never counted as the leader's finished trades and shown without a result.
 */
function EndedByFollowers({ positions, renderSignal }: { positions: LeaderPosition[]; renderSignal?: (seq: number) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-2" data-testid="ended-by-followers" data-count={positions.length}>
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" className="-ml-2.5 h-auto min-h-8 max-w-full self-start text-left text-sm font-normal whitespace-normal text-muted-foreground" data-testid="ended-by-followers-toggle" />}
      >
        {endedByFollowersLine(positions.length)}
        <ChevronDownIcon data-icon="inline-end" aria-hidden="true" className={cn("transition-transform", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="mb-2 max-w-[65ch] text-xs text-muted-foreground">
          Every follower in these trades left on their own before a close signal sold it, so they have no result for this leader and are not counted.
        </p>
        <ul className="flex flex-col gap-2 text-sm">
          {positions.map((p) => (
            <li key={p.id} className="flex flex-col gap-1 rounded-lg border bg-card px-4 py-3" data-testid="ended-by-followers-item" data-asset={assetSymbol(p)}>
              <span className="font-medium">
                {assetSymbol(p)} <span className="font-normal text-muted-foreground">· {entriesLabel(p.entries.length)} · {plural(p.vaults, "vault")}</span>
              </span>
              <span className="text-muted-foreground">
                <Dates position={p} inline />
              </span>
              <SignalsLine position={p} renderSignal={renderSignal} />
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

const moreText = (hidden: number, count: number, all: boolean) => (all ? `Show all ${count.toLocaleString("en-US")}` : `Show ${hidden.toLocaleString("en-US")} more`);

/** When it ran: times on one day ("Dec 7, 2026, 4:41 → 4:42 AM"), dates across days; and how long it was held. */
function Dates({ position: p, inline = false }: { position: AnyPosition; inline?: boolean }) {
  const held = heldFor(p);
  const span = tradeSpan(p.openedAt, p.closedAt);
  return (
    <span className={cn("flex gap-x-1.5", inline ? "flex-row flex-wrap items-center" : "flex-col")}>
      {span?.sameDay ? (
        <span className={cn("inline-flex gap-x-1.5", inline ? "flex-wrap items-center" : "flex-col")}>
          <span className="whitespace-nowrap">
            {span.day}
            {inline && ","}
          </span>
          <span className="inline-flex items-center gap-x-1.5 whitespace-nowrap">
            <time dateTime={p.openedAt!}>{span.from}</time>
            <ArrowRightIcon aria-hidden="true" className="size-3 text-muted-foreground" />
            <span className="sr-only">to</span>
            <time dateTime={p.closedAt!}>{span.to}</time>
          </span>
        </span>
      ) : (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          <DateText at={p.openedAt} />
          <ArrowRightIcon aria-hidden="true" className="size-3 text-muted-foreground" />
          <span className="sr-only">to</span>
          <DateText at={p.closedAt} />
        </span>
      )}
      {held && <span className="text-xs text-muted-foreground">held {held}</span>}
    </span>
  );
}

/** A price figure with its unit below (the column is narrow). */
function PriceCell({ price, position }: { price: string | null; position: AnyPosition }) {
  return (
    <span className="inline-flex flex-col items-end">
      <PriceText price={price} position={position} className="[&>span]:hidden" />
      {price !== null && (
        <span className="text-xs text-muted-foreground">
          {fundingSymbol(position)} per {assetSymbol(position)}
        </span>
      )}
    </span>
  );
}

/**
 * The signals of a leader's trade, each checkable: "Signals 41, 43 → 44" (entries, then the
 * sells). Nothing when no leg has a signal number.
 */
function SignalsLine({ position: p, renderSignal }: { position: LeaderPosition; renderSignal?: (seq: number) => ReactNode }) {
  const seqs = (legs: { signalSeq: number | null }[]) => [...new Set(legs.map((l) => l.signalSeq).filter((s): s is number => s !== null))];
  const ins = seqs(p.entries);
  const outs = seqs(p.exits);
  if (ins.length + outs.length === 0) return null;
  const list = (xs: number[]) =>
    xs.map((s, i) => (
      <span key={s}>
        {i > 0 && ", "}
        {renderSignal ? renderSignal(s) : s}
      </span>
    ));
  return (
    <span className="text-xs text-muted-foreground tabular-nums" data-testid="finished-signals">
      {ins.length + outs.length === 1 ? "Signal " : "Signals "}
      {list(ins)}
      {outs.length > 0 && (
        <>
          {ins.length > 0 && (
            <>
              {" "}
              <ArrowRightIcon aria-hidden="true" className="inline size-3" />
              <span className="sr-only"> then sold on </span>{" "}
            </>
          )}
          {list(outs)}
        </>
      )}
    </span>
  );
}

/** Every transaction of a vault's trade, oldest first: buys and sells on signals, and an Exit now's withdrawal and sale. */
function legsOf(p: VaultPosition): { key: string; side: string; tx: string }[] {
  const legs: { key: string; side: string; tx: string; at: string }[] = [];
  for (const e of p.entries) legs.push({ key: `b-${e.tx}`, side: `Buy · ${signalName(e.signalSeq)}`, tx: e.tx, at: e.at });
  for (const x of p.exits) {
    if (isWalletExit(x)) {
      if (x.withdrawTx) legs.push({ key: `w-${x.withdrawTx}`, side: "Withdrawn to your wallet", tx: x.withdrawTx, at: x.at });
      legs.push({ key: `s-${x.tx}`, side: "Sold from your wallet", tx: x.tx, at: x.at });
    } else legs.push({ key: `s-${x.tx}`, side: `Sell · ${signalName(x.signalSeq)}`, tx: x.tx, at: x.at });
  }
  return legs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * The first buy and the last sell of a vault's trade, each linked, then every other transaction
 * behind "+N more transactions" (a disclosure). An Exit now's sale reads "Sold from your wallet".
 */
function TxLinks({ position: p, align = "end" }: { position: VaultPosition; align?: "start" | "end" }) {
  const [open, setOpen] = useState(false);
  const buy = p.entries[0];
  const sell = p.exits[p.exits.length - 1];
  const all = legsOf(p);
  const shown = (buy ? 1 : 0) + (sell ? 1 : 0);
  const more = all.length - shown;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={cn("flex flex-col gap-1", align === "end" ? "items-end" : "items-start")}>
      <span className={cn("inline-flex flex-wrap items-center gap-x-3 gap-y-1", align === "end" ? "justify-end" : "justify-start")}>
        {buy && (
          <span className="whitespace-nowrap">
            <span className="text-xs text-muted-foreground">Buy </span>
            <TxLink hash={buy.tx} chars={4} />
          </span>
        )}
        {sell && (
          <span className="whitespace-nowrap">
            <span className="text-xs text-muted-foreground">{isWalletExit(sell) ? "Sold from wallet " : "Sell "}</span>
            <TxLink hash={sell.tx} chars={4} />
          </span>
        )}
        {!sell && p.closedBy === "withdrawal" && <span className="text-xs text-muted-foreground">withdrawn, kept</span>}
        {more > 0 && (
          <CollapsibleTrigger
            render={<Button variant="link" size="sm" className="h-auto p-0 text-xs text-muted-foreground" data-testid="finished-more-tx" />}
          >
            {open ? "Fewer transactions" : `+${plural(more, "more transaction")}`}
            <ChevronDownIcon data-icon="inline-end" aria-hidden="true" className={cn("transition-transform", open && "rotate-180")} />
          </CollapsibleTrigger>
        )}
      </span>
      {more > 0 && (
        <CollapsibleContent>
          <ol className={cn("flex flex-col gap-0.5 text-xs", align === "end" ? "items-end" : "items-start")} data-testid="finished-all-tx">
            {all.map((l) => (
              <li key={l.key} className="whitespace-nowrap">
                <span className="text-muted-foreground">{l.side} </span>
                <TxLink hash={l.tx} chars={4} />
              </li>
            ))}
          </ol>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}
