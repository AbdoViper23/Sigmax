import type { UseQueryResult } from "@tanstack/react-query";
import { EyeIcon, EyeOffIcon, KeyRoundIcon, LockKeyholeIcon, LogOutIcon } from "lucide-react";
import type { ReactNode } from "react";

import { FinishedTradesTable, LeaderPositionCard, NoOpenTrades, PositionsBoundary } from "@/components/positions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { FEE_NOTES } from "@/lib/copy";
import { deployment } from "@/lib/deployment";
import { formatPercent, plural } from "@/lib/format";
import { lockLeader, type SignalNote } from "@/lib/notebook";
import { assetSymbol, fundingSymbol, pctNumber, poolFeeText, sharedFeeText, signalName, useLeaderPositions, type Holdings, type LeaderPosition } from "@/lib/positions";
import type { Session } from "@/lib/session";
import type { IndexWait, PrivateViewState } from "@/lib/studio";
import { cn } from "@/lib/utils";

import { NoteLine } from "./PrivateNotes";

type OpenTradesQuery = UseQueryResult<{ positions: LeaderPosition[]; holdings?: Holdings } | null>;

/** The private view's controls, from `usePrivateView` and the notebook. */
export interface PrivateView {
  state: PrivateViewState;
  /** Which wallet prompt is waiting: 1 (session) or 2 (notebook key); 0 when none. */
  step: 0 | 1 | 2;
  busy: boolean;
  unlock: () => Promise<boolean>;
  /** The notebook's last problem (declined, not indexed yet, unreachable), in words. */
  notebookError: string | null;
}

/** A position the studio can close: both tokens are assets of this deployment. */
export function closablePair(p: LeaderPosition): { base: string; quote: string } | null {
  const base = assetSymbol(p);
  const quote = fundingSymbol(p);
  return deployment.assets[base] && deployment.assets[quote] && base !== quote ? { base, quote } : null;
}

/**
 * The leader's open trades, for the leader alone. Locked until "Unlock my private view" (two wallet
 * signatures in a row: the session, then the notebook key; neither moves funds); then one card per
 * open position with "Close now" (sell all of the asset in every follower vault, after the studio's
 * one confirmation dialog) and "Partial close" (the publish form, prefilled). A close started here
 * shows its progress above the cards (`closeRun`). While the index has not read a run's swaps
 * (`wait`), the list is read again every few seconds and says so.
 */
export function OpenTrades({
  address,
  session,
  view,
  query,
  wait,
  notes,
  commitmentOf,
  busy,
  closeRun,
  onCloseNow,
  onPartialClose,
}: {
  address: string;
  session: Pick<Session, "status" | "error">;
  view: PrivateView;
  query: OpenTradesQuery;
  /** A settled run whose swaps the index has not counted yet; null when none. */
  wait: IndexWait | null;
  notes: ReadonlyMap<string, SignalNote>;
  /** A signal's commitment by its number, from the leader's record. */
  commitmentOf: (seq: number | null) => string | undefined;
  /** A publish is under way: closes wait. */
  busy: boolean;
  /** A close started here: its progress and result, shown above the cards. */
  closeRun?: ReactNode;
  /** "Close now" on a trade: ask for confirmation (`opener` gets focus back on cancel). */
  onCloseNow: (pair: { base: string; quote: string }, opener: HTMLElement) => void;
  onPartialClose: (pair: { base: string; quote: string }) => void;
}) {
  const unlocked = view.state !== "locked";
  return (
    <section aria-labelledby="open-trades-title" className="flex min-w-0 flex-col gap-4" data-testid="open-trades" data-state={session.status} data-view={view.state}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="open-trades-title" className="scroll-mt-20 text-xl font-semibold tracking-tight" tabIndex={-1}>
            Open trades
          </h2>
          <p className="max-w-[65ch] text-sm text-muted-foreground">
            How each trade your followers&apos; vaults are in is doing, at the Reflector price. Only you see this list: copied swaps are public on-chain, but
            Sigmax does not show your open trades to anyone else.
          </p>
        </div>
        {unlocked && <PrivateViewStatus address={address} view={view} />}
      </div>

      {closeRun}

      {!unlocked ? (
        <LockedView view={view} error={session.error ?? view.notebookError} />
      ) : (
        <PositionsBoundary
          query={query}
          loadingLabel="Reading your open trades…"
          errorTitle="Your open trades could not be loaded"
          unavailable={<NoOpenTrades who="your followers' vaults" compact />}
        >
          {(data) => (
            <div className="flex flex-col gap-4">
              {wait && <IndexPending wait={wait} />}
              {data.positions.length === 0 ? (
                wait?.kind === "entry" ? null : <NoOpenTrades who="your followers' vaults" compact />
              ) : (
                <ul className="flex flex-col gap-4" data-testid="open-trade-list">
                  {data.positions.map((p) => {
                    const pair = closablePair(p);
                    return (
                      <li key={p.id} className="min-w-0">
                        <LeaderPositionCard
                          position={p}
                          data-testid="open-trade"
                          actions={
                            pair ? (
                              <>
                                <Button
                                  onClick={(e) => onCloseNow(pair, e.currentTarget)}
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
                          footer={
                            <div className="flex flex-col gap-3">
                              <ExitFeeNote position={p} />
                              <TradeNotes position={p} notes={notes} commitmentOf={commitmentOf} view={view} />
                            </div>
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </PositionsBoundary>
      )}
    </section>
  );
}

/** "Private view on · Lock", or "Signal details locked" with the one button that opens them. One Lock for both. */
function PrivateViewStatus({ address, view }: { address: string; view: PrivateView }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="private-view-status">
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <EyeIcon className="size-4 text-primary" aria-hidden="true" />
        {view.state === "on" ? "Private view on" : "Trades shown, signal details locked"}
      </span>
      <Button variant="ghost" size="sm" onClick={() => lockLeader(address)} data-testid="lock-trades">
        <LogOutIcon data-icon="inline-start" aria-hidden="true" />
        Lock
      </Button>
    </div>
  );
}

/** Before the session: what unlocking does, said up front, and the one button. */
function LockedView({ view, error }: { view: PrivateView; error: string | null }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed bg-card p-5 sm:p-6" data-testid="trades-locked">
      <div className="flex items-center gap-2 font-medium">
        <EyeOffIcon className="size-4 text-primary" aria-hidden="true" />
        Your open trades and signal details are private
      </div>
      <p className="max-w-[65ch] text-sm text-muted-foreground" data-testid="unlock-explainer">
        <span className="font-medium text-foreground">Your wallet asks twice. Neither moves funds or costs a fee.</span> The first signature proves to the
        Sigmax relay that this address is yours, for this tab and 12 hours at most. The second makes the key that opens your encrypted signal notes.
      </p>
      <Button onClick={() => void view.unlock()} disabled={view.busy} data-testid="unlock-private">
        {view.busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <LockKeyholeIcon data-icon="inline-start" aria-hidden="true" />}
        {view.busy ? `Confirm in your wallet (${view.step === 2 ? 2 : 1} of 2)…` : "Unlock my private view"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-danger" data-testid="unlock-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** A run's swaps that the index has not read yet: said in place of a stale list. */
function IndexPending({ wait }: { wait: IndexWait }) {
  const vaults = plural(wait.copied, "vault");
  return (
    <p role="status" className="flex items-start gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground" data-testid="trades-pending" data-kind={wait.kind}>
      <Spinner className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>
        {wait.kind === "entry"
          ? `Your entry was copied into ${vaults}. It appears here once Sigmax's relay has read the swap, usually within a minute.`
          : `Your close sold in ${vaults}. This list updates once Sigmax's relay has read the swaps, usually within a minute.`}
      </span>
    </p>
  );
}

/**
 * Under an open trade: roughly what closing now would realize, after the pool's fee on the sell
 * (the card says the change is before it). Shown only when the relay reports the position's fee.
 */
function ExitFeeNote({ position }: { position: LeaderPosition }) {
  const fee = poolFeeText(position);
  const bps = typeof position.poolFeeBps === "number" ? position.poolFeeBps : null;
  const change = pctNumber(position.resultPct);
  if (change === null || bps === null || !fee) return null;
  const ifClosed = (1 + change / 100) * (1 - bps / 10_000) - 1;
  return (
    <p className="text-sm text-muted-foreground" data-testid="exit-fee-note">
      If closed now: about <span className="font-medium text-foreground tabular-nums">{formatPercent(ifClosed)}</span> after the sell&apos;s {fee} pool fee.
    </p>
  );
}

/**
 * The private details of the signals in a trade, when the leader's notebook (or this browser) has
 * them; while the notebook is locked, the button that opens it.
 */
function TradeNotes({
  position,
  notes,
  commitmentOf,
  view,
}: {
  position: LeaderPosition;
  notes: ReadonlyMap<string, SignalNote>;
  commitmentOf: (seq: number | null) => string | undefined;
  view: PrivateView;
}) {
  const legs = [...position.entries, ...position.exits].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const known = legs.flatMap((leg) => {
    const c = commitmentOf(leg.signalSeq);
    const note = c ? notes.get(c) : undefined;
    return note ? [{ seq: leg.signalSeq, note }] : [];
  });
  const locked = view.state !== "on";
  if (!known.length && !locked) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-accent/30 p-3" data-testid="trade-notes">
      <h4 className="text-xs font-medium text-muted-foreground">Your signals in it (only you see this)</h4>
      {known.length > 0 && (
        <ul className="flex flex-col gap-1">
          {known.map(({ seq, note }) => (
            <li key={note.commitment} className={cn("flex flex-wrap gap-x-2")}>
              <span className="text-sm font-medium tabular-nums">{signalName(seq)}:</span>
              <NoteLine note={note} />
            </li>
          ))}
        </ul>
      )}
      {locked && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>{known.length ? "Details of other signals are in your locked notebook." : "Each signal's size and prices are in your locked notebook."}</span>
          <Button variant="outline" size="sm" onClick={() => void view.unlock()} disabled={view.busy} data-testid="trade-notes-unlock">
            {view.busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <KeyRoundIcon data-icon="inline-start" aria-hidden="true" />}
            {view.busy ? "Confirm in your wallet…" : "Show my signal details"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The leader's finished trades: public, chain-proven entry and exit, realized result after the pool's fees. */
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
        {(data) => (
          <div className="flex flex-col gap-3">
            {data.positions.length > 0 && (
              <p className="max-w-[65ch] text-sm text-muted-foreground" data-testid="history-fee-note">
                {FEE_NOTES.resultsLine(sharedFeeText(data.positions))}
              </p>
            )}
            <FinishedTradesTable positions={data.positions} perspective="leader" heading={null} label="Your finished trades" initial={{ wide: 10, narrow: 3 }} />
          </div>
        )}
      </PositionsBoundary>
    </section>
  );
}

/** For a leader with no signal yet: one line where open trades and history will be. */
export function TradesNotYet() {
  return (
    <section aria-labelledby="trades-not-yet-title" className="flex min-w-0 flex-col gap-2" data-testid="trades-not-yet">
      <h2 id="trades-not-yet-title" className="text-xl font-semibold tracking-tight">
        Your trades
      </h2>
      <p className="max-w-[65ch] text-sm text-muted-foreground">Open trades and history appear here after your first entry.</p>
    </section>
  );
}
