import { Amount, Usd } from "@/components/sigmax/Amount";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useOraclePrices, valueUsd, viewAssets } from "@/lib/portfolio";
import type { VaultView } from "@/lib/vault";

import { Section } from "@/components/sigmax/Section";

/**
 * What the vault holds, per asset and in total, valued at the Reflector price (the same price the
 * vault checks every trade against). An asset without a price is shown without a value and the
 * total says it is partial.
 */
export function BalancesCard({ view }: { view: VaultView }) {
  const prices = useOraclePrices();
  const assets = viewAssets(view);
  const value = prices.data ? valueUsd(view.balances, assets, prices.data) : null;
  const funding = view.state?.policy.fundingAsset;

  return (
    <Section id="balances" title="Balances">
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
