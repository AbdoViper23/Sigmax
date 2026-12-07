import { useQuery } from "@tanstack/react-query";
import { EyeOffIcon, LockKeyholeIcon, LogOutIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { FinishedTradesTable, LeaderPositionCard, NoOpenTrades, PositionsBoundary } from "@/components/positions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { deployment } from "@/lib/deployment";
import { lockLeader, type SignalNote } from "@/lib/notebook";
import { assetSymbol, fetchLeaderPositions, fundingSymbol, signalName, useLeaderPositions, type LeaderPosition } from "@/lib/positions";
import { RelayError } from "@/lib/relay";
import type { useLeaderSession } from "@/lib/session";
import { studioKeys } from "@/lib/studio";
import { cn } from "@/lib/utils";

import { NoteLine } from "./PrivateNotes";

type Session = ReturnType<typeof useLeaderSession>;

/** How long, after a close settles, the open trades are read again while the relay indexes the swaps. */
const REFRESH_AFTER_CLOSE_MS = 90_000;

/** A position the studio can close: both tokens are assets of this deployment. */
export function closablePair(p: LeaderPosition): { base: string; quote: string } | null {
  const base = assetSymbol(p);
  const quote = fundingSymbol(p);
  return deployment.assets[base] && deployment.assets[quote] && base !== quote ? { base, quote } : null;
}

/**
 * The leader's open trades, for the leader alone. Locked until "Unlock my trades" (one wallet
 * signature for this tab's session, which moves no funds); then one card per open position with
 * "Close now" (sell all of the asset in every follower vault, after a confirm dialog) and "Partial
 * close" (the publish form, prefilled). The close runs through the studio's one publish flow; its
 * progress shows here, above the cards, and the list is read again until the relay has the swaps.
 */
export function OpenTrades({
  address,
  session,
  notes,
  commitmentOf,
  busy,
  closing,
  closeRun,
  onCloseNow,
  onPartialClose,
}: {
  address: string;
  session: Session;
  notes: ReadonlyMap<string, SignalNote>;
  /** A signal's commitment by its number, from the leader's record. */
  commitmentOf: (seq: number | null) => string | undefined;
  /** A publish is under way: closes wait. */
  busy: boolean;
  /** Set while a close started here is running or its result shows: refresh when it settles. */
  closing: { settled: boolean } | null;
  /** That close's progress and result, shown above the cards. */
  closeRun?: ReactNode;
  onCloseNow: (pair: { base: string; quote: string }) => void;
  onPartialClose: (pair: { base: string; quote: string }) => void;
}) {
  const unlocked = session.status === "unlocked";
  const [refreshUntil, setRefreshUntil] = useState(0);
  const [confirming, setConfirming] = useState<{ base: string; quote: string; vaults: number } | null>(null);
  const { run } = session;

  const query = useQuery({
    queryKey: studioKeys.openPositions(address),
    queryFn: ({ signal }) => run((token) => fetchLeaderPositions(address, "open", { token, signal })),
    enabled: unlocked,
    staleTime: 15_000,
    retry: (count, e) => e instanceof RelayError && e.status === 503 && count < 3,
    retryDelay: 5_000,
    refetchInterval: () => (Date.now() < refreshUntil ? 5_000 : false),
  });

  // A close from here settled: read the open trades again for a while, as the relay indexes the swaps.
  const settled = !!closing?.settled;
  const { refetch } = query;
  useEffect(() => {
    if (!settled) return;
    setRefreshUntil(Date.now() + REFRESH_AFTER_CLOSE_MS);
    void refetch();
  }, [settled, refetch]);

  return (
    <section aria-labelledby="open-trades-title" className="flex min-w-0 flex-col gap-4" data-testid="open-trades" data-state={session.status}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="open-trades-title" className="text-xl font-semibold tracking-tight">
            Open trades
          </h2>
          <p className="max-w-[65ch] text-sm text-muted-foreground">
            How each trade your followers&apos; vaults are in is doing, at the Reflector price. Only you see this list: copied swaps are public on-chain, but
            Sigmax does not show your open trades to anyone else.
          </p>
        </div>
        {unlocked && (
          <Button variant="ghost" size="sm" onClick={() => lockLeader(address)} data-testid="lock-trades">
            <LogOutIcon data-icon="inline-start" aria-hidden="true" />
            Lock
          </Button>
        )}
      </div>

      {closeRun}

      {!unlocked ? (
        <LockedTrades session={session} />
      ) : (
        <PositionsBoundary
          query={query}
          loadingLabel="Reading your open trades…"
          errorTitle="Your open trades could not be loaded"
          unavailable={<NoOpenTrades who="your followers' vaults" />}
        >
          {(data) =>
            data.positions.length === 0 ? (
              <NoOpenTrades who="your followers' vaults" />
            ) : (
              <ul className="flex flex-col gap-4" data-testid="open-trade-list">
                {data.positions.map((p) => {
                  const pair = closablePair(p);
                  const holding = data.holdings ? (data.holdings[p.asset]?.vaults ?? 0) : undefined;
                  return (
                    <li key={p.id} className="min-w-0">
                      <LeaderPositionCard
                        position={p}
                        holdingVaults={holding}
                        data-testid="open-trade"
                        actions={
                          pair ? (
                            <>
                              <Button
                                onClick={() => setConfirming({ ...pair, vaults: holding ?? p.vaultsOpen })}
                                disabled={busy}
                                data-testid="close-now"
                                aria-label={`Close now: sell all ${pair.base}`}
                              >
                                Close now
                              </Button>
                              <Button variant="outline" onClick={() => onPartialClose(pair)} disabled={busy} data-testid="partial-close">
                                Partial close
                              </Button>
                              {busy && <span className="text-sm text-muted-foreground">A signal is being published. Closes wait until it is done.</span>}
                            </>
                          ) : (
                            <span className="text-sm text-muted-foreground">This asset is not one Sigmax trades, so it cannot be closed from here.</span>
                          )
                        }
                        footer={<TradeNotes position={p} notes={notes} commitmentOf={commitmentOf} />}
                      />
                    </li>
                  );
                })}
              </ul>
            )
          }
        </PositionsBoundary>
      )}

      <AlertDialog open={confirming !== null} onOpenChange={(o) => !o && setConfirming(null)}>
        <AlertDialogContent className="max-w-[calc(100%-2rem)] sm:max-w-lg" data-testid="close-dialog">
          {confirming && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Sell all {confirming.base} in every follower vault?</AlertDialogTitle>
                <AlertDialogDescription>
                  This publishes a close signal: every vault that follows you sells all of the {confirming.base} it holds, back into {confirming.quote}, at
                  the current price, as far as the pool&apos;s depth and each vault&apos;s own limits allow. It includes what earlier entries bought, and
                  it cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <p className="text-sm text-muted-foreground">
                Your wallet then asks you to sign the commit, as for any signal. The result appears here, vault by vault.
              </p>
              <AlertDialogFooter>
                <AlertDialogCancel data-testid="close-dialog-cancel">Keep the trade open</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    const { base, quote } = confirming;
                    setConfirming(null);
                    onCloseNow({ base, quote });
                  }}
                  data-testid="close-confirm"
                >
                  Sell all {confirming.base} now
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** Before the session: what it is, and the one button. */
function LockedTrades({ session }: { session: Session }) {
  const busy = session.status === "unlocking";
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed bg-card p-5 sm:p-6" data-testid="trades-locked">
      <div className="flex items-center gap-2 font-medium">
        <EyeOffIcon className="size-4 text-primary" aria-hidden="true" />
        Your open trades are private
      </div>
      <p className="max-w-[65ch] text-sm text-muted-foreground">
        To see them, sign one message in your wallet. It proves to the Sigmax relay that this address is yours, for this tab and 12 hours at most. It moves no
        funds and costs no fee.
      </p>
      <Button onClick={() => void session.start()} disabled={busy} data-testid="unlock-trades">
        {busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <LockKeyholeIcon data-icon="inline-start" aria-hidden="true" />}
        {busy ? "Confirm in your wallet…" : "Unlock my trades"}
      </Button>
      {session.error && (
        <p role="alert" className="text-sm text-danger" data-testid="unlock-error">
          {session.error}
        </p>
      )}
    </div>
  );
}

/** The private details of the signals in a trade, when the leader's notebook (or this browser) has them. */
function TradeNotes({
  position,
  notes,
  commitmentOf,
}: {
  position: LeaderPosition;
  notes: ReadonlyMap<string, SignalNote>;
  commitmentOf: (seq: number | null) => string | undefined;
}) {
  const legs = [...position.entries, ...position.exits].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const known = legs.flatMap((leg) => {
    const c = commitmentOf(leg.signalSeq);
    const note = c ? notes.get(c) : undefined;
    return note ? [{ seq: leg.signalSeq, note }] : [];
  });
  if (!known.length) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-accent/30 p-3" data-testid="trade-notes">
      <h4 className="text-xs font-medium text-muted-foreground">Your signals in it (only you see this)</h4>
      <ul className="flex flex-col gap-1">
        {known.map(({ seq, note }) => (
          <li key={note.commitment} className={cn("flex flex-wrap gap-x-2")}>
            <span className="text-sm font-medium tabular-nums">{signalName(seq)}:</span>
            <NoteLine note={note} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The leader's finished trades: public, chain-proven entry and exit, realized result. */
export function TradeHistory({ address }: { address: string }) {
  const query = useLeaderPositions(address, "closed");
  return (
    <section aria-labelledby="trade-history-title" className="flex min-w-0 flex-col gap-4" data-testid="trade-history">
      <div className="flex flex-col gap-1">
        <h2 id="trade-history-title" className="text-xl font-semibold tracking-tight">
          History
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          Your finished trades: opened, then fully sold. Entry and exit prices come from the pool&apos;s fills on-chain. Your public page lists the same.
        </p>
      </div>
      <PositionsBoundary query={query} loadingLabel="Reading your finished trades…" errorTitle="Your finished trades could not be loaded">
        {(data) => <FinishedTradesTable positions={data.positions} perspective="leader" heading={null} label="Your finished trades" initial={{ wide: 10, narrow: 3 }} />}
      </PositionsBoundary>
    </section>
  );
}
