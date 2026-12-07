import type { UseQueryResult } from "@tanstack/react-query";
import { ChevronRightIcon, LockIcon } from "lucide-react";

import { Fig, PriceText, ResultText } from "@/components/positions/parts";
import { StillReading } from "@/components/positions/PositionStates";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Hint } from "@/components/sigmax/Hint";
import { Section } from "@/components/sigmax/Section";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { NoMessageSigning, useCanSignMessages } from "@/components/wallet/MessageSigning";
import { shortAddress } from "@/lib/format";
import { assetSymbol, type VaultPosition } from "@/lib/positions";
import { RelayError } from "@/lib/relay";
import type { Session } from "@/lib/session";

/** The one visible sentence on who sees what. */
const PRIVACY = "Only you see your open trades here; the copied swaps themselves are public on Stellar.";

/**
 * The follower's open trades across every vault they own, first on the portfolio. Locked: one
 * signature (`useSession(owner)`, no funds move) shows them. Unlocked: one row per open trade
 * (asset, the leader it copies, average entry, current price, change since entry), each linking to
 * its vault, where Exit now lives (no exit here). Empty only once every vault has answered.
 *
 * Root: `[data-testid="portfolio-open-trades"]`; rows `[data-testid="portfolio-open-trade"]`.
 */
export function OpenTradesAll({ session, queries }: { session: Session; queries: UseQueryResult<VaultPosition[] | null>[] }) {
  const unlocked = session.status === "unlocked";
  return (
    <Section
      id="your-open-trades"
      title="Your open trades"
      description={PRIVACY}
      className="mb-8"
      data-testid="portfolio-open-trades"
      action={
        unlocked && (
          <Button variant="ghost" size="sm" className="-mr-2.5 h-7 text-xs text-muted-foreground" onClick={session.end} data-testid="portfolio-private-on">
            <LockIcon data-icon="inline-start" aria-hidden="true" />
            Hide again
          </Button>
        )
      }
    >
      {unlocked ? <Trades queries={queries} /> : <Unlock session={session} />}
    </Section>
  );
}

/** Locked: the button and its Hint (the section's description is the one privacy line). */
function Unlock({ session }: { session: Session }) {
  const canSign = useCanSignMessages();
  if (!canSign) return <NoMessageSigning what="your open trades" />;
  const busy = session.status === "unlocking";
  return (
    <div className="flex flex-col items-start gap-3" data-testid="portfolio-private-off">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button onClick={() => void session.start()} disabled={busy} data-testid="unlock-open-trades">
          {busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <LockIcon data-icon="inline-start" aria-hidden="true" />}
          {busy ? "Waiting for your wallet…" : "Show my open trades"}
        </Button>
        <Hint label="showing your open trades">
          Your wallet signs one message to prove it owns these vaults: no funds move and no transaction is signed. The view stays open in this tab.
        </Hint>
      </div>
      {session.error && (
        <p role="alert" className="text-sm text-danger" data-testid="unlock-error">
          {session.error}
        </p>
      )}
    </div>
  );
}

function Trades({ queries }: { queries: UseQueryResult<VaultPosition[] | null>[] }) {
  if (queries.some((q) => q.isPending)) return <LoadingState label="Loading your open trades…" rows={3} />;

  // A failed refetch keeps its old data: leave that vault's rows out, as the vault page does.
  const rows = queries
    .flatMap((q) => (q.isError ? [] : (q.data ?? [])))
    .filter((p) => p.state === "open")
    .sort((a, b) => (b.openedAt ? Date.parse(b.openedAt) : 0) - (a.openedAt ? Date.parse(a.openedAt) : 0));
  const failed = queries.filter((q) => q.isError || q.data === null);
  const retry = () => failed.forEach((q) => void q.refetch());
  const indexing = failed.length > 0 && failed.every((q) => q.error instanceof RelayError && q.error.status === 503);
  const firstError = failed.find((q) => q.isError)?.error ?? new Error("Sigmax's relay does not serve open trades for this vault.");

  return (
    <>
      {failed.length > 0 &&
        (indexing ? (
          <StillReading onRetry={retry} />
        ) : (
          <ErrorState
            title={failed.length === queries.length ? "Your open trades could not be loaded" : "Some vaults' open trades could not be loaded"}
            error={firstError}
            onRetry={retry}
          />
        ))}
      {rows.length > 0 ? (
        <ul className="flex flex-col divide-y rounded-lg border" aria-label="Open trades">
          {rows.map((p) => (
            <OpenTradeRow key={`${p.vault}-${p.id}`} position={p} />
          ))}
        </ul>
      ) : failed.length === 0 ? (
        <EmptyState title="No open trades right now." className="border-dashed p-5 md:p-6" />
      ) : null}
    </>
  );
}

/** One open trade: what and whose, the prices, the change, and the way to its vault. */
function OpenTradeRow({ position: p }: { position: VaultPosition }) {
  const sym = assetSymbol(p);
  const vault = shortAddress(p.vault);
  return (
    <li
      className="grid grid-flow-row-dense grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 px-4 py-3 md:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]"
      data-testid="portfolio-open-trade"
      data-asset={sym}
      data-vault={p.vault}
    >
      <div className="flex min-w-0 items-center gap-3">
        <AddressAvatar address={p.leader} size={28} />
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">
            {sym}
            <span className="sr-only"> trade</span>
          </h3>
          <p className="truncate text-xs text-muted-foreground">
            Following{" "}
            <span className="font-mono" translate="no" title={p.leader}>
              {shortAddress(p.leader)}
            </span>
          </p>
        </div>
      </div>
      <dl className="col-span-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-x-3 sm:gap-x-4 md:col-span-1 md:grid-cols-3">
        <Fig label="Avg entry">
          <PriceText price={p.avgEntryPrice} position={p} className="whitespace-normal lg:whitespace-nowrap [&>span]:whitespace-nowrap" />
        </Fig>
        <Fig label="Now">
          <PriceText price={p.currentPrice} position={p} className="whitespace-normal lg:whitespace-nowrap [&>span]:whitespace-nowrap" />
        </Fig>
        <Fig label="Change">
          <ResultText position={p} label={false} />
        </Fig>
      </dl>
      <ButtonLink
        to="/portfolio/$vault"
        params={{ vault: p.vault }}
        variant="outline"
        size="sm"
        aria-label={`Open vault ${vault}, where its ${sym} trade can be exited`}
        data-testid="portfolio-open-trade-vault"
      >
        Vault
        <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
      </ButtonLink>
    </li>
  );
}
