import { ArrowRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { MoreButton } from "@/components/sigmax/TradeTable";
import { TxLink } from "@/components/sigmax/TxLink";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { plural } from "@/lib/format";
import { assetSymbol, entriesLabel, finishedHeading, fundingSymbol, heldFor, isVaultPosition, POSITIONS_LIMIT, type AnyPosition, type VaultPosition } from "@/lib/positions";
import { cn } from "@/lib/utils";

import { DateText, PriceText, ResultText } from "./parts";

/** `leader`: one leader's finished trades across follower vaults (a Vaults column). `vault`: one vault's (transaction links). */
export type FinishedPerspective = "leader" | "vault";

export interface FinishedTradesTableProps {
  /** Closed positions as the relay serves them (`?state=closed`), newest closed first. Open ones are ignored. */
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
  /** Shown instead of the table when there is no finished trade. Default: `NoFinishedTrades`-like sentence. */
  empty?: ReactNode;
  /** Rows shown before "Show N more", per layout (`wide`: the table; `narrow`: the stacked list). Default all. */
  initial?: { wide?: number; narrow?: number };
  /** The relay's page size; a full page is said as "Latest N". Default 200. */
  limit?: number;
  className?: string;
  "data-testid"?: string;
}

/**
 * Finished trades only (opened, then fully exited): asset and entries, when it opened and
 * finished, the average entry and exit prices (chain-proven: from the pool's fills), the realized
 * result, and the vaults (leader) or the transactions (vault). A trade the owner ended by
 * withdrawing has no result and says so. A table once its container is 48rem wide, a stacked list
 * below. Presentational: the caller fetches, and handles loading, errors and indexing
 * (`PositionsBoundary`).
 *
 * Root: `section[data-testid]` (default "finished-trades"); rows `[data-testid="finished-row"]`
 * (table) and `[data-testid="finished-item"]` (list), each with `data-result` on the result.
 */
export function FinishedTradesTable({
  positions,
  perspective,
  heading,
  headingLevel = 2,
  label = "Finished trades",
  description,
  empty,
  initial,
  limit = POSITIONS_LIMIT,
  className,
  "data-testid": testId = "finished-trades",
}: FinishedTradesTableProps) {
  const [expanded, setExpanded] = useState(false);
  const rows = positions.filter((p) => p.state === "closed");
  const count = rows.length;
  const H = `h${headingLevel}` as const;
  const headingText = heading === undefined ? finishedHeading(count, limit) : heading;
  const name = typeof headingText === "string" ? headingText : label;
  const wide = expanded || initial?.wide === undefined ? count : Math.min(count, initial.wide);
  const narrow = expanded || initial?.narrow === undefined ? count : Math.min(count, initial.narrow);
  const showVaults = perspective === "leader";

  return (
    <section
      aria-labelledby={headingText !== null ? `${testId}-title` : undefined}
      aria-label={headingText === null ? label : undefined}
      className={cn("@container flex min-w-0 flex-col gap-4", className)}
      data-testid={testId}
    >
      {(headingText !== null || description) && (
        <div className="flex flex-col gap-1">
          {headingText !== null && (
            <H id={`${testId}-title`} className={headingLevel === 2 ? "text-xl font-semibold tracking-tight" : "text-base font-semibold"} data-testid={`${testId}-heading`}>
              {headingText}
            </H>
          )}
          {description && <p className="max-w-[65ch] text-sm text-muted-foreground">{description}</p>}
        </div>
      )}

      {count === 0 ? (
        (empty ?? <p className="text-sm text-muted-foreground">No finished trade yet. A trade appears here once it is fully sold.</p>)
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-xl border bg-card @3xl:block">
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
                  <TableHead scope="col" className="text-right">
                    Result
                  </TableHead>
                  <TableHead scope="col" className="pr-5 text-right">
                    {showVaults ? "Vaults" : "Transactions"}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.slice(0, wide).map((p) => (
                  <TableRow key={p.id} data-testid="finished-row" data-asset={assetSymbol(p)}>
                    <TableHead scope="row" className="py-2.5 pl-5 font-normal">
                      <div className="flex flex-col">
                        <span className="font-medium">{assetSymbol(p)}</span>
                        <span className="text-xs text-muted-foreground">{entriesLabel(p.entries.length)}</span>
                      </div>
                    </TableHead>
                    <TableCell>
                      <Dates position={p} />
                    </TableCell>
                    <TableCell className="text-right">
                      <PriceCell price={p.avgEntryPrice} position={p} />
                    </TableCell>
                    <TableCell className="text-right">
                      <PriceCell price={p.avgExitPrice} position={p} />
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      <ResultText position={p} />
                    </TableCell>
                    <TableCell className="pr-5 text-right">{isVaultPosition(p) ? <TxLinks position={p} /> : <span className="tabular-nums">{p.vaults}</span>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="flex flex-col gap-2 @3xl:hidden" aria-label={`${name}, newest first`}>
            {rows.slice(0, narrow).map((p) => (
              <li key={p.id} className="flex flex-col gap-1.5 rounded-xl border bg-card p-4 text-sm" data-testid="finished-item" data-asset={assetSymbol(p)}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">
                    {assetSymbol(p)} <span className="font-normal text-muted-foreground">· {entriesLabel(p.entries.length)}</span>
                  </span>
                  <span className="font-medium">
                    <ResultText position={p} />
                  </span>
                </div>
                <div className="text-muted-foreground">
                  <Dates position={p} inline />
                </div>
                <div className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
                  <span>Entry</span>
                  <PriceText price={p.avgEntryPrice} position={p} className="text-foreground" />
                  <ArrowRightIcon aria-hidden="true" className="size-3" />
                  <span>exit</span>
                  <PriceText price={p.avgExitPrice} position={p} className="text-foreground" />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-muted-foreground">
                  {isVaultPosition(p) ? <TxLinks position={p} align="start" /> : <span>{plural(p.vaults, "vault")}</span>}
                </div>
              </li>
            ))}
          </ul>

          <MoreButton
            count={count}
            wideLimit={initial?.wide}
            narrowLimit={initial?.narrow}
            all={count < limit}
            expanded={expanded}
            onToggle={() => setExpanded((e) => !e)}
            data-testid={`${testId}-more`}
          />
        </>
      )}
    </section>
  );
}

function Dates({ position: p, inline = false }: { position: AnyPosition; inline?: boolean }) {
  const held = heldFor(p);
  return (
    <span className={cn("flex gap-x-1.5", inline ? "flex-row flex-wrap items-center" : "flex-col")}>
      <span className="inline-flex flex-wrap items-center gap-x-1.5">
        <DateText at={p.openedAt} />
        <ArrowRightIcon aria-hidden="true" className="size-3 text-muted-foreground" />
        <span className="sr-only">to</span>
        <DateText at={p.closedAt} />
      </span>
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

/** The first buy and the last sell of a vault's trade, each linked; how many more there were. */
function TxLinks({ position: p, align = "end" }: { position: VaultPosition; align?: "start" | "end" }) {
  const buy = p.entries[0];
  const sell = p.exits[p.exits.length - 1];
  const more = p.entries.length + p.exits.length - (buy ? 1 : 0) - (sell ? 1 : 0);
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-3 gap-y-1", align === "end" ? "justify-end" : "justify-start")}>
      {buy && (
        <span className="whitespace-nowrap">
          <span className="text-xs text-muted-foreground">Buy </span>
          <TxLink hash={buy.tx} chars={4} />
        </span>
      )}
      {sell && (
        <span className="whitespace-nowrap">
          <span className="text-xs text-muted-foreground">Sell </span>
          <TxLink hash={sell.tx} chars={4} />
        </span>
      )}
      {!sell && p.closedBy === "withdrawal" && <span className="text-xs text-muted-foreground">withdrawn</span>}
      {more > 0 && <span className="text-xs text-muted-foreground">+{more} more</span>}
    </span>
  );
}
