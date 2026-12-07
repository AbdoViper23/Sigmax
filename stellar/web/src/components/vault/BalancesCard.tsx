import { Amount, Usd } from "@/components/sigmax/Amount";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RESULTS_NOT_SHOWN } from "@/lib/copy";
import { formatDateOnly, netDepositedLines, useOraclePrices, useSummaryPending, useVaultSummary, valueUsd, viewAssets, type VaultSummary } from "@/lib/portfolio";
import { RelayError } from "@/lib/relay";
import type { VaultView } from "@/lib/vault";

import { Section } from "@/components/sigmax/Section";

/**
 * What the vault holds, per asset and in total, valued at the Reflector price (the same price the
 * vault checks every trade against). An asset without a price is shown without a value and the
 * total says it is partial. Beside it, what the owner put in (deposits minus withdrawals, from the
 * relay's index) when the relay reports it, and the one sentence about results: no gain or loss
 * figure is computed.
 */
export function BalancesCard({ view }: { view: VaultView }) {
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
  const comparable = !!net && net.historyComplete && !updating;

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
        {RESULTS_NOT_SHOWN}
        {comparable && " Compare Total value with Net deposited."}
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
                {a.token === funding && <span className="ml-2 text-xs font-normal text-muted-foreground">funding asset</span>}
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

/** Deposits minus withdrawals, per asset, with the USD figure when the relay values it. */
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
  const lines = summary ? netDepositedLines(summary, assets, funding) : [];
  const fundingSymbol = assets.find((a) => a.token === funding)?.symbol ?? assets[0]?.symbol ?? "";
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
        ) : indexing || !summary ? (
          <span className="text-base font-normal text-muted-foreground">Still reading the chain…</span>
        ) : lines.length === 0 ? (
          <Amount value={0n} symbol={fundingSymbol} />
        ) : (
          lines.map((l) => <Amount key={l.token} value={l.amount} symbol={l.symbol} />)
        )}
      </div>
      {summary && (
        <p className="text-xs text-muted-foreground">
          {summary.netDepositedUsd !== null && (lines.length > 1 || (lines[0] && lines[0].token !== funding)) && (
            <>
              <Usd value={summary.netDepositedUsd} /> at today&apos;s Reflector prices.{" "}
            </>
          )}
          Counts deposits and withdrawals made through Sigmax
          {summary.historyComplete ? "" : summary.since ? ` since ${formatDateOnly(new Date(summary.since))}, when Sigmax's history starts` : " that Sigmax has indexed; older ones are missing"}
          . Tokens sent straight to the vault are not counted.
        </p>
      )}
    </div>
  );
}
