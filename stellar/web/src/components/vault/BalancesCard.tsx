import { Amount, Usd } from "@/components/sigmax/Amount";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { COMPARE_NET, formatDateOnly, netDeposited, plusTradesSentence, useOraclePrices, useSummaryPending, useVaultSummary, valueUsd, viewAssets, type VaultSummary } from "@/lib/portfolio";
import { RelayError } from "@/lib/relay";
import type { VaultView } from "@/lib/vault";

import { Section } from "@/components/sigmax/Section";

/**
 * What the vault holds, per asset and in total, valued at the Reflector price (the same price the
 * vault checks every trade against). An asset without a price is shown without a value and the
 * total says it is partial. Beside it, what the owner put in (deposits minus withdrawals, from the
 * relay's index) when the relay reports it, and where each trade's result is: per trade, under
 * Open trades and History, never one return figure for the whole vault.
 */
/** Where results are: per trade, from the pool's fills. No single return figure for the vault. */
const TRADE_RESULTS_WHERE = "Each trade's entry price and result are under Open trades and History, from the pool's own fills.";
/** The same for anyone but the owner, who cannot open Open trades. */
const TRADE_RESULTS_WHERE_PUBLIC = "Each finished trade's prices and result are under History, from the pool's own fills.";

export function BalancesCard({ view, owner = false }: { view: VaultView; /** The viewer manages this vault (sees Open trades). */ owner?: boolean }) {
  const prices = useOraclePrices();
  const assets = viewAssets(view);
  const value = prices.data ? valueUsd(view.balances, assets, prices.data) : null;
  const funding = view.state?.policy.fundingAsset;
  const summary = useVaultSummary(view.vault);
  const net = summary.data ?? null;
  const netPending = summary.isPending;
  const netIndexing = summary.error instanceof RelayError && summary.error.status === 503;
  const updating = useSummaryPending(view.vault);
  // Compare the two figures only when the net is current and covers the vault's whole life.
  // After an Exit now the net leaves out what trades returned ("plus trades"): no comparison then.
  const comparable = !!net && net.historyComplete && !updating && netDeposited(net, assets, funding).fromTrades.length === 0;

  return (
    <Section id="balances" title="Balances">
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-[auto_1fr]">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-normal text-muted-foreground">Total value</h3>
          <div className="text-4xl font-semibold tracking-tight tabular-nums" data-testid="vault-total">
            {value ? <Usd value={value.usd} /> : prices.isError ? <span className="text-muted-foreground">—</span> : <Skeleton className="h-10 w-40" />}
          </div>
          <p className="text-xs text-muted-foreground">
            {prices.isError ? (
              <>
                The Reflector price could not be read, so values are not shown.{" "}
                <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => void prices.refetch()}>
                  Try again
                </Button>
              </>
            ) : value?.unpriced.length ? (
              `Partial: no Reflector price for ${value.unpriced.join(", ")}.`
            ) : (
              "At the Reflector oracle price, the one the vault checks every trade against."
            )}
          </p>
        </div>
        {(net || netPending || netIndexing) && <NetDeposited summary={net} pending={netPending} indexing={netIndexing} updating={updating} assets={assets} funding={funding} />}
      </div>
      <p className="max-w-[65ch] text-sm text-muted-foreground" data-testid="results-note">
        {owner ? TRADE_RESULTS_WHERE : TRADE_RESULTS_WHERE_PUBLIC}
        {comparable && ` ${COMPARE_NET}`}
      </p>
      <Table data-testid="balances-table">
        <TableCaption className="sr-only">What the vault holds, per asset</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Asset</TableHead>
            <TableHead scope="col" className="text-right">
              Amount
            </TableHead>
            <TableHead scope="col" className="text-right">
              Value
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {assets.map((a) => (
            <TableRow key={a.token} data-asset={a.symbol}>
              <TableHead scope="row" className="font-medium">
                {a.symbol}
                {a.token === funding && <span className="ml-2 text-xs font-normal text-muted-foreground max-sm:ml-0 max-sm:block">funding asset</span>}
              </TableHead>
              <TableCell className="text-right" data-testid={`balance-${a.symbol}`}>
                <Amount value={view.balances[a.token] ?? 0n} />
              </TableCell>
              <TableCell className="text-right">
                {value ? value.byToken[a.token] === null ? <span className="text-muted-foreground">no price</span> : <Usd value={value.byToken[a.token]!} /> : <Skeleton className="ml-auto h-4 w-16" />}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}

/** Deposits minus withdrawals in the assets deposited; USD only when it adds something (`netDeposited`). */
function NetDeposited({
  summary,
  pending,
  indexing,
  updating,
  assets,
  funding,
}: {
  summary: VaultSummary | null;
  pending: boolean;
  indexing: boolean;
  /** A confirmed deposit or withdrawal is not in the figure yet. */
  updating: boolean;
  assets: ReturnType<typeof viewAssets>;
  funding: string | undefined;
}) {
  const net = summary ? netDeposited(summary, assets, funding) : null;
  return (
    <div className="flex flex-col gap-1" data-testid="net-deposited" data-updating={updating ? "true" : undefined}>
      <h3 className="flex items-center gap-2 text-sm font-normal text-muted-foreground">
        Net deposited
        {updating && (
          <span className="inline-flex items-center gap-1 text-xs" data-testid="net-updating">
            <Spinner aria-hidden="true" className="size-3" />
            Updating…
          </span>
        )}
      </h3>
      <div data-testid="net-figure" className="flex min-h-10 flex-wrap items-baseline gap-x-3 text-2xl font-semibold tracking-tight tabular-nums sm:mt-1">
        {pending ? (
          <Skeleton className="h-8 w-32" />
        ) : indexing || !net ? (
          <span className="text-base font-normal text-muted-foreground">Still reading the chain…</span>
        ) : net.lines.length === 0 ? (
          <Amount value={0n} symbol={net.fundingSymbol} />
        ) : (
          net.lines.map((l) => <Amount key={l.token} value={l.amount} symbol={l.symbol} />)
        )}
      </div>
      {summary && net && (
        <p className="text-xs text-muted-foreground">
          {net.showUsd && net.usd !== null && (
            <>
              About <Usd value={net.usd} /> at today&apos;s Reflector prices.{" "}
            </>
          )}
          {net.fromTrades.length > 0 && (
            <span className="block pb-1 text-foreground" data-testid="net-plus-trades">
              {plusTradesSentence(net)}
            </span>
          )}
          Counts deposits and withdrawals made through Sigmax
          {summary.historyComplete ? "" : summary.since ? ` since ${formatDateOnly(new Date(summary.since))}, when Sigmax's history starts` : " that Sigmax has indexed; older ones are missing"}
          . Tokens sent straight to the vault are not counted.
        </p>
      )}
    </div>
  );
}
