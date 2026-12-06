import { ArrowRightIcon, HistoryIcon } from "lucide-react";

import { Amount } from "@/components/sigmax/Amount";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { TxLink } from "@/components/sigmax/TxLink";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { symbolFor } from "@/lib/deployment";
import { formatDateTime, formatPrice, formatRelative, shortAddress } from "@/lib/format";
import { tradePrice } from "@/lib/portfolio";
import { useVaultActivity } from "@/lib/queries";
import { RelayError, type CopiedTrade } from "@/lib/relay";

import { Section } from "./Section";

/**
 * Every trade this vault copied, newest first, from the relay's index of `SwapAuthorized` events:
 * when, which signal, the pair, amount in and out, the fill price and the transaction. A table on
 * wide screens, stacked rows on phones.
 */
export function ActivityCard({ vault }: { vault: string }) {
  const q = useVaultActivity(vault);
  const count = q.data?.length;
  return (
    <Section
      id="activity"
      title="Activity"
      description={count ? `${count === 1 ? "1 copied trade" : `${count} copied trades`}, newest first. Amounts are what the pool actually returned.` : "Trades this vault copied from its leader."}
    >
      <ActivityBody q={q} />
    </Section>
  );
}

function ActivityBody({ q }: { q: ReturnType<typeof useVaultActivity> }) {
  if (q.isPending) return <LoadingState label="Loading copied trades…" rows={4} />;
  if (q.isError) {
    const e = q.error;
    if (e instanceof RelayError && e.status === 503) {
      return (
        <Alert variant="info" role="none">
          <HistoryIcon aria-hidden="true" />
          <AlertTitle>Still reading the chain</AlertTitle>
          <AlertDescription>
            <p>Sigmax&apos;s relay is catching up with recent ledgers. Copied trades appear here in a minute.</p>
            <Button size="sm" variant="outline" onClick={() => void q.refetch()} className="mt-2">
              Check again
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    if (e instanceof RelayError && e.status === 404) {
      return (
        <EmptyState
          icon={HistoryIcon}
          title="This vault is not in Sigmax's index"
          description="Only vaults made by Sigmax's vault factory are followed. Its balances and limits above are read from the chain directly."
        />
      );
    }
    return <ErrorState title="Copied trades could not be loaded" error={e} onRetry={() => void q.refetch()} />;
  }
  const trades = q.data;
  if (trades.length === 0) {
    return (
      <EmptyState
        icon={HistoryIcon}
        title="No copied trades yet"
        description="When your leader publishes a signal that fits your limits, the trade this vault makes appears here with its transaction."
        className="border-dashed"
      />
    );
  }
  return (
    <>
      <Table className="hidden md:table" data-testid="activity-table">
        <TableCaption className="sr-only">Copied trades of this vault, newest first</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Time</TableHead>
            <TableHead scope="col">Signal</TableHead>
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
            <TableHead scope="col" className="text-right">
              Transaction
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {trades.map((t) => (
            <TableRow key={`${t.tx}-${t.vault}`}>
              <TableCell>
                <When at={t.at} />
              </TableCell>
              <TableCell>
                <span className="font-mono text-xs" title={t.signal} translate="no">
                  {shortAddress(t.signal, 5)}
                </span>
              </TableCell>
              <TableCell>
                <Pair t={t} />
              </TableCell>
              <TableCell className="text-right">
                <Amount value={t.amountIn} token={t.tokenIn} digits={2} fixed />
              </TableCell>
              <TableCell className="text-right">
                <Received t={t} />
              </TableCell>
              <TableCell className="text-right">
                <Price t={t} />
              </TableCell>
              <TableCell className="text-right">
                <TxLink hash={t.tx} chars={4} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <ul className="flex flex-col divide-y md:hidden" aria-label="Copied trades, newest first">
        {trades.map((t) => (
          <li key={`${t.tx}-${t.vault}`} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
            <div className="flex items-center justify-between gap-2 text-sm">
              <Pair t={t} />
              <When at={t.at} />
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 text-sm">
              <Amount value={t.amountIn} token={t.tokenIn} digits={2} fixed />
              <ArrowRightIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
              <span className="sr-only">for</span>
              <Received t={t} />
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <Price t={t} />
              <TxLink hash={t.tx} chars={4} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function When({ at }: { at: string }) {
  return (
    <time dateTime={at} title={formatDateTime(at)} className="whitespace-nowrap text-muted-foreground">
      {formatRelative(at)}
    </time>
  );
}

function Pair({ t }: { t: CopiedTrade }) {
  return (
    <span className="inline-flex items-center gap-1 font-medium whitespace-nowrap">
      {symbolFor(t.tokenIn)}
      <ArrowRightIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
      <span className="sr-only">to</span>
      {symbolFor(t.tokenOut)}
    </span>
  );
}

function Received({ t }: { t: CopiedTrade }) {
  if (t.amountOut !== null) return <Amount value={t.amountOut} token={t.tokenOut} digits={2} fixed />;
  return (
    <span title="The relay did not see the fill; this is the least the vault accepted.">
      <span className="text-muted-foreground">at least </span>
      <Amount value={t.minOut} token={t.tokenOut} digits={2} fixed />
    </span>
  );
}

function Price({ t }: { t: CopiedTrade }) {
  const p = tradePrice(t);
  if (!p) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="whitespace-nowrap tabular-nums">
      {p.bound !== "exact" && <span className="text-muted-foreground">{p.bound} </span>}
      {formatPrice(p.value, 4)}
      <span className="ml-1 text-muted-foreground">
        {p.quote}/{p.base}
      </span>
    </span>
  );
}
