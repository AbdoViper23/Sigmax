import { LogOutIcon } from "lucide-react";
import { useState } from "react";

import { NoOpenTrades, StillReading } from "@/components/positions/PositionStates";
import { VaultPositionCard } from "@/components/positions/VaultPositionCard";
import { Usd } from "@/components/sigmax/Amount";
import { Section } from "@/components/sigmax/Section";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { plural } from "@/lib/format";
import { useOraclePrices, valueUsd, viewAssets } from "@/lib/portfolio";
import { openItems, positionAmount, useVaultPositions, type OpenItem } from "@/lib/positions";
import { RelayError } from "@/lib/relay";
import { cn } from "@/lib/utils";
import type { VaultView } from "@/lib/vault";

import { ExitDialog } from "./ExitDialog";

/**
 * A vault's open trades: one card per asset it bought on a signal and still holds (from the
 * relay's positions, with the on-chain holding beside them), then any other asset it holds that
 * no copied trade explains. The owner gets "Exit now" on each: a guided withdraw-then-sell from
 * their wallet (`ExitDialog`). Everyone else sees the same figures without the button.
 */
export function OpenTradesCard({ view, me, isOwner, ownerReason }: { view: VaultView; me: string | null; isOwner: boolean; ownerReason: string | null }) {
  const q = useVaultPositions(view.vault, "open");
  const assets = viewAssets(view);
  const funding = view.state?.policy.fundingAsset;
  const items = openItems(q.data ?? [], view.balances, assets, funding);
  const trades = items.filter((i) => i.position);
  const held = items.filter((i) => !i.position);
  const [exit, setExit] = useState<OpenItem | null>(null);
  const [exitOpen, setExitOpen] = useState(false);
  /** Each opening starts a fresh flow. */
  const [opened, setOpened] = useState(0);
  const canExit = isOwner && !!me;
  const owner = isOwner || ownerReason !== null;

  const exitButton = (item: OpenItem) =>
    item.held === 0n ? (
      <span className="text-xs text-muted-foreground" data-testid="position-emptied">
        The vault holds none of it now. Sigmax&apos;s record lists it under History within a minute or two.
      </span>
    ) : owner && (item.held ?? 0n) > 0n ? (
      <>
        <Button
          variant="outline"
          onClick={() => {
            setExit(item);
            setOpened((n) => n + 1);
            setExitOpen(true);
          }}
          disabled={!canExit}
          data-testid="exit-now"
          data-asset={item.symbol}
        >
          <LogOutIcon data-icon="inline-start" aria-hidden="true" />
          Exit now
        </Button>
        <span className="text-xs text-muted-foreground">{ownerReason ?? `Withdraw the ${item.symbol}, then sell it for ${fundingSymbolOf(view)} from your wallet.`}</span>
      </>
    ) : undefined;

  const description = trades.length
    ? `${plural(trades.length, "trade")} this vault is in now: each entry, the average entry price, and how it is doing at the Reflector price.`
    : "Assets this vault bought on a signal and still holds, with their entry price and how they are doing.";

  return (
    <Section id="open-trades" title="Open trades" description={description} data-testid="open-trades">
      {q.isPending ? (
        <LoadingState label="Loading open trades…" rows={3} />
      ) : q.isError && q.error instanceof RelayError && q.error.status === 503 ? (
        <StillReading onRetry={() => void q.refetch()} />
      ) : q.isError ? (
        <ErrorState title="Open trades could not be loaded" error={q.error} onRetry={() => void q.refetch()} />
      ) : trades.length === 0 && held.length === 0 ? (
        <NoOpenTrades />
      ) : null}

      {!q.isPending && trades.length === 0 && held.length > 0 && !q.isError && <p className="text-sm text-muted-foreground">No open copied trade.</p>}

      {trades.map((i) => (
        <VaultPositionCard key={i.position!.id} position={i.position!} held={i.held} actions={exitButton(i)} />
      ))}

      {held.length > 0 && !q.isPending && (
        <div className={cn("flex flex-col gap-3", trades.length > 0 && "border-t pt-4")}>
          <h3 className="text-sm font-semibold">Also in the vault</h3>
          {held.map((i) => (
            <HeldAssetCard key={i.asset} item={i} view={view} known={q.isSuccess && q.data !== null} actions={exitButton(i)} />
          ))}
        </div>
      )}

      {exit && me && <ExitDialog key={`${exit.asset}-${opened}`} view={view} item={exit} me={me} open={exitOpen} onOpenChange={setExitOpen} />}
    </Section>
  );
}

const fundingSymbolOf = (view: VaultView) => viewAssets(view).find((a) => a.token === view.state?.policy.fundingAsset)?.symbol ?? "the funding asset";

/** An asset the vault holds that no open copied trade explains: the amount and its value, no entry price. */
function HeldAssetCard({ item, view, known, actions }: { item: OpenItem; view: VaultView; known: boolean; actions?: React.ReactNode }) {
  const prices = useOraclePrices();
  const value = prices.data ? valueUsd({ [item.asset]: item.held ?? 0n }, viewAssets(view).filter((a) => a.token === item.asset), prices.data) : null;
  return (
    <article className={cn(cardClass, "flex flex-col gap-3 p-4 sm:p-5")} data-testid="held-asset" data-asset={item.symbol} aria-label={`${item.symbol} held outside a trade`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h4 className="text-base font-semibold">{item.symbol}</h4>
        <span className="text-base font-semibold tabular-nums">
          {positionAmount(item.held ?? 0n, item.decimals)} <span className="font-normal text-muted-foreground">{item.symbol}</span>
          {value && value.byToken[item.asset] != null && (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              about <Usd value={value.byToken[item.asset]!} />
            </span>
          )}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">
        {known
          ? "Not from a copied trade Sigmax has read: you deposited it, or a trade before Sigmax's history left it. It has no entry price, so no change is shown."
          : "Sigmax cannot read this vault's trades right now, so no entry price or change is shown for it."}
      </p>
      {actions && <div className="flex flex-wrap items-center gap-2 border-t pt-3">{actions}</div>}
    </article>
  );
}
