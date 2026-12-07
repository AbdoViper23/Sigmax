import type { VaultCheck } from "@sigmax/stellar-client";
import type { UseQueryResult } from "@tanstack/react-query";
import { ArrowRightIcon, ChevronRightIcon } from "lucide-react";

import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { Amount, Usd } from "@/components/sigmax/Amount";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ErrorState } from "@/components/sigmax/states";
import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { COPY_TERMS } from "@/lib/copy";
import { symbolFor } from "@/lib/deployment";
import { formatDateTime, formatRelative, plural, shortAddress, toDate } from "@/lib/format";
import { formatDateOnly, formatDateTimeZone, netDeposited, plusTradesList, statusLabel, statusTone, tradesLast24h, valueUsd, viewAssets, vaultStatus, type Prices, type VaultSummary } from "@/lib/portfolio";
import { openTradeCount, symbolsOfOpen, type VaultPosition } from "@/lib/positions";
import type { CopiedTrade } from "@/lib/relay";
import { cn } from "@/lib/utils";
import type { VaultView } from "@/lib/vault";

/**
 * One vault in the follower's list: the leader it follows, how it stands, what it holds and is
 * worth, and its recent copying. The whole row reads left to right; the one action opens the vault.
 */
export function VaultRow({
  vault,
  leaderHint,
  netReported,
  summary,
  view,
  check,
  activity,
  privateView = false,
  openPositions,
  prices,
}: {
  vault: string;
  /** The leader the relay reported, shown while the vault itself loads. */
  leaderHint: string | null;
  /** The relay's list reported a net for this vault: keep its place while the summary loads. */
  netReported: boolean;
  /** `GET /vaults/:vault/summary`; null data: not served, the figure is left out. */
  summary: UseQueryResult<VaultSummary | null>;
  view: UseQueryResult<VaultView>;
  check: UseQueryResult<VaultCheck>;
  activity: UseQueryResult<CopiedTrade[]>;
  /**
   * The owner's private view is on (`useSession(owner)`): the activity includes open trades' copies,
   * and `openPositions` lists the open trades. Off: the activity is finished trades only, so the
   * recent-copy figures say "Shown to you once unlocked" instead of a count that leaves trades out.
   */
  privateView?: boolean;
  /** The vault's open positions (owner's view only); undefined while unknown or locked. */
  openPositions?: VaultPosition[] | null;
  prices: Prices | undefined;
}) {
  const v = view.data;
  const leader = v?.state?.policy.leader ?? leaderHint;
  const status = v ? vaultStatus(v, check.data) : null;
  const value = v && prices ? valueUsd(v.balances, viewAssets(v), prices) : null;
  const last = activity.data?.[0];
  const openTrades = openPositions ? openTradeCount(openPositions) : undefined;
  // Once the vault is read: its funding asset decides whether the USD figure adds anything.
  const net = summary.data && v ? netDeposited(summary.data, viewAssets(v), v.state?.policy.fundingAsset) : null;
  const hasNet = !!net || (netReported && (summary.isPending || (!!summary.data && !v)));

  return (
    <li>
      <Card className="gap-0 py-0" data-testid="vault-row" data-vault={vault}>
        <div className="flex flex-col gap-4 p-4 sm:p-5 md:flex-row md:items-center">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {leader ? <AddressAvatar address={leader} size={40} /> : <Skeleton className="size-10 rounded-[22%]" />}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {leader || v ? (
                  <h3 className="text-base font-semibold">
                    {leader ? (
                      <span className="inline-flex flex-wrap items-center gap-x-1.5">
                        <span>Following</span>
                        <Address value={leader} leaderLink copy={false} explorer={false} />
                      </span>
                    ) : (
                      "Leader unknown"
                    )}
                  </h3>
                ) : (
                  <Skeleton className="h-5 w-40" />
                )}
                {status && <StatusBadge tone={statusTone[status]}>{statusLabel[status]}</StatusBadge>}
                {openTrades !== undefined && openTrades > 0 && (
                  <span data-testid="row-open-trades" className="inline-flex">
                    <StatusBadge tone="info">{plural(openTrades, "open trade")}</StatusBadge>
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                Vault{" "}
                <span className="font-mono text-[0.9em]" translate="no" title={vault}>
                  {shortAddress(vault)}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-end justify-between gap-4 md:flex-col md:items-end md:gap-1">
            <div className="text-xl font-semibold tabular-nums md:text-right">
              {value ? <Usd value={value.usd} /> : view.isError ? <span className="text-muted-foreground">—</span> : <Skeleton className="h-6 w-24" />}
            </div>
            <div className="flex flex-wrap justify-end gap-x-3 text-sm text-muted-foreground">
              {v ? (
                viewAssets(v).map((a) => (
                  <Amount key={a.token} value={v.balances[a.token] ?? 0n} symbol={a.symbol} />
                ))
              ) : view.isError ? null : (
                <Skeleton className="h-4 w-32" />
              )}
            </div>
          </div>

          <ButtonLink
            to="/portfolio/$vault"
            params={{ vault }}
            variant="outline"
            className="md:ml-2"
            aria-label={`Open vault ${shortAddress(vault)}`}
            data-testid="open-vault"
          >
            Open
            <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
          </ButtonLink>
        </div>

        {view.isError ? (
          <div className="border-t p-4 sm:px-5">
            <ErrorState title="This vault could not be read" error={view.error} onRetry={() => void view.refetch()} />
          </div>
        ) : (
          <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-3 border-t bg-muted/30 px-4 py-3 text-sm sm:px-5", hasNet ? "md:grid-cols-5" : "md:grid-cols-4")}>
            {hasNet && (
              <div className="flex flex-col gap-0.5" data-testid="row-net-deposited">
                <dt className="text-xs text-muted-foreground">Net deposited</dt>
                <dd className="font-medium">
                  {net ? (
                    <>
                      <span className="inline-flex flex-wrap gap-x-2">
                        {net.lines.length === 0 ? <Amount value={0n} symbol={net.fundingSymbol} /> : net.lines.map((l) => <Amount key={l.token} value={l.amount} symbol={l.symbol} />)}
                      </span>
                      {net.showUsd && net.usd !== null && (
                        <span className="block text-xs font-normal text-muted-foreground">
                          about <Usd value={net.usd} /> today
                        </span>
                      )}
                      {net.fromTrades.length > 0 && (
                        <span className="block text-xs font-normal text-muted-foreground" data-testid="row-net-plus-trades">
                          plus trades ({plusTradesList(net)} withdrawn)
                        </span>
                      )}
                      {!net.complete && <span className="block text-xs font-normal text-muted-foreground">since Sigmax&apos;s history starts</span>}
                    </>
                  ) : (
                    <Skeleton className="h-4 w-20" />
                  )}
                </dd>
              </div>
            )}
            <div className="flex flex-col gap-0.5" data-testid="row-open-figure">
              <dt className="text-xs text-muted-foreground">Open trades</dt>
              <dd className="font-medium">
                {!privateView ? (
                  <span className="font-normal text-muted-foreground">Private</span>
                ) : openPositions === undefined ? (
                  <Skeleton className="h-4 w-12" />
                ) : openPositions === null ? (
                  <span className="font-normal text-muted-foreground">Not available</span>
                ) : (
                  <span className="tabular-nums">
                    {openTrades}
                    {openTrades ? <span className="font-normal text-muted-foreground"> ({symbolsOfOpen(openPositions).join(", ")})</span> : null}
                  </span>
                )}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">Trades, last 24 h</dt>
              <dd className="font-medium tabular-nums">
                {!privateView ? (
                  <span className="font-normal text-muted-foreground">Private</span>
                ) : activity.data ? (
                  tradesLast24h(activity.data)
                ) : activity.isError ? (
                  "—"
                ) : (
                  <Skeleton className="h-4 w-6" />
                )}
              </dd>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">Last copied trade</dt>
              <dd className="min-w-0 font-medium">
                {!privateView ? (
                  <span className="font-normal text-muted-foreground">Private</span>
                ) : last ? (
                  <span className="inline-flex flex-wrap items-center gap-x-1.5">
                    <time dateTime={last.at} title={formatDateTime(last.at)}>
                      {formatRelative(last.at)}
                    </time>
                    <span className="inline-flex items-center gap-1 font-normal text-muted-foreground">
                      {symbolFor(last.tokenIn)}
                      <ArrowRightIcon aria-hidden="true" className="size-3" />
                      <span className="sr-only">to</span>
                      {symbolFor(last.tokenOut)}
                    </span>
                  </span>
                ) : activity.data ? (
                  <span className="font-normal text-muted-foreground">None yet</span>
                ) : activity.isError ? (
                  <span className="font-normal text-muted-foreground">Not available</span>
                ) : (
                  <Skeleton className="h-4 w-20" />
                )}
              </dd>
            </div>
            <div className={cn("flex flex-col gap-0.5", hasNet && "col-span-2 md:col-span-1")}>
              <dt className="text-xs text-muted-foreground">{COPY_TERMS.period}</dt>
              <dd className="font-medium">
                {v?.state ? (
                  <time dateTime={toDate(v.state.policy.expiresAt).toISOString()} title={formatDateTimeZone(toDate(v.state.policy.expiresAt))}>
                    {Number(v.state.policy.expiresAt) * 1000 > Date.now() ? "Ends " : "Ended "}
                    {formatDateOnly(toDate(v.state.policy.expiresAt))}
                    <span className="font-normal text-muted-foreground"> ({formatRelative(toDate(v.state.policy.expiresAt))})</span>
                  </time>
                ) : v ? (
                  <span className="font-normal text-muted-foreground">Could not be read</span>
                ) : (
                  <Skeleton className="h-4 w-24" />
                )}
              </dd>
            </div>
          </dl>
        )}
      </Card>
    </li>
  );
}
