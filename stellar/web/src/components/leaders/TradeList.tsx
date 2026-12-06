import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { Amount } from "@/components/sigmax/Amount";
import { TxLink } from "@/components/sigmax/TxLink";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatPrice, formatRelative, shortAddress } from "@/lib/format";
import { tradeView } from "@/lib/leaders";
import type { CopiedTrade } from "@/lib/relay";

const FIRST = 10;

/** Recent trades vaults copied from this leader: who, what, how much in and out, at what price, and the transaction. */
export function TradeList({ trades }: { trades: CopiedTrade[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? trades : trades.slice(0, FIRST);
  return (
    <section aria-labelledby="trades-title" data-testid="trade-list">
      <h2 id="trades-title" className="text-xl font-semibold tracking-tight">
        Recent copied trades
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">Each is a swap a follower vault made on one of these signals, filled by the pool on-chain.</p>

      <div className="mt-5 hidden overflow-hidden rounded-xl border bg-card md:block">
        <Table>
          <TableCaption className="sr-only">Recent copied trades, newest first</TableCaption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col" className="pl-5">
                When
              </TableHead>
              <TableHead scope="col">Vault</TableHead>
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
            {shown.map((t) => {
              const v = tradeView(t);
              return (
                <TableRow key={`${t.tx}-${t.vault}`}>
                  <TableCell className="pl-5 text-muted-foreground">
                    <time dateTime={t.at} title={formatDateTime(t.at)}>
                      {formatRelative(t.at)}
                    </time>
                  </TableCell>
                  <TableCell>
                    <VaultLink vault={t.vault} />
                  </TableCell>
                  <TableCell>
                    {v.side} {v.asset}
                  </TableCell>
                  <TableCell className="text-right">
                    <Amount value={t.amountIn} token={t.tokenIn} digits={2} />
                  </TableCell>
                  <TableCell className="text-right">{t.amountOut === null ? <Unknown /> : <Amount value={t.amountOut} token={t.tokenOut} digits={2} />}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Price v={v} />
                  </TableCell>
                  <TableCell className="pr-5 text-right">
                    <TxLink hash={t.tx} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <ul className="mt-5 flex flex-col gap-2 md:hidden" aria-label="Recent copied trades, newest first">
        {shown.map((t) => {
          const v = tradeView(t);
          return (
            <li key={`${t.tx}-${t.vault}`} className="rounded-xl border bg-card p-4 text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium">
                  {v.side} {v.asset}
                </span>
                <time dateTime={t.at} title={formatDateTime(t.at)} className="text-muted-foreground">
                  {formatRelative(t.at)}
                </time>
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5">
                <Amount value={t.amountIn} token={t.tokenIn} digits={2} />
                <span aria-hidden="true" className="text-muted-foreground">
                  →
                </span>
                <span className="sr-only">for</span>
                {t.amountOut === null ? <Unknown /> : <Amount value={t.amountOut} token={t.tokenOut} digits={2} />}
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                <span>
                  <Price v={v} />
                </span>
                <span className="flex items-center gap-3">
                  <VaultLink vault={t.vault} />
                  <TxLink hash={t.tx} chars={4} />
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      {trades.length > FIRST && (
        <Button variant="ghost" className="mt-3" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show fewer" : `Show all ${trades.length} trades`}
        </Button>
      )}
    </section>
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
      {shortAddress(vault)}
    </Link>
  );
}

function Price({ v }: { v: ReturnType<typeof tradeView> }) {
  if (v.price === null) return <Unknown />;
  return (
    <>
      {formatPrice(v.price)} <span className="text-muted-foreground">{v.quote} per {v.asset}</span>
    </>
  );
}

function Unknown() {
  return (
    <span className="text-muted-foreground" title="The pool's output for this trade is not known yet">
      Not known
    </span>
  );
}
