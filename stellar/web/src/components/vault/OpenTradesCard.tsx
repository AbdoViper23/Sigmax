import { CircleCheckIcon, LockIcon, LogOutIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { NoOpenTrades, StillReading } from "@/components/positions/PositionStates";
import { VaultPositionCard } from "@/components/positions/VaultPositionCard";
import { Usd } from "@/components/sigmax/Amount";
import { Hint } from "@/components/sigmax/Hint";
import { Section } from "@/components/sigmax/Section";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
import { TxLink } from "@/components/sigmax/TxLink";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { NoMessageSigning, useCanSignMessages } from "@/components/wallet/MessageSigning";
import { formatToken, plural } from "@/lib/format";
import {
  exitRecordFinal,
  exitRefusalText,
  exitRoute,
  recordExit,
  removePendingExit,
  savePendingExit,
  setPendingExitSale,
  useOraclePrices,
  usePendingExits,
  valueUsd,
  viewAssets,
  type ExitRecord,
  type PendingExit,
} from "@/lib/portfolio";
import { openItems, positionAmount, useVaultPositions, type OpenItem } from "@/lib/positions";
import { useQueryClient } from "@tanstack/react-query";
import { RelayError } from "@/lib/relay";
import type { Session } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { VaultView } from "@/lib/vault";

import { ExitDialog } from "./ExitDialog";
import { PendingRecords, SellLater } from "./PendingExits";

/** The note every visitor but the unlocked owner reads in place of the open trades. */
export const OWNER_ONLY_OPEN = "Open trades are shown only to the vault's owner.";

/** A finished Exit now, kept on the page after the dialog closes. */
interface ExitDone {
  symbol: string;
  /** The asset was a copied trade's (the relay can record its sale); false for a holding outside any trade. */
  copied: boolean;
  fundSym: string;
  received: bigint | null;
  sold: boolean;
  saleTx: string | null;
  withdrawTx: string;
}

/**
 * A vault's open trades, for its owner only (round 3, decision 1): everyone else reads one honest
 * line, and the owner unlocks them with one wallet signature that moves no funds ("Show my open
 * trades", `useSession(owner)`). Unlocked: one card per asset the vault bought on a signal and
 * still holds (from the relay's positions, with the on-chain holding beside them), then any other
 * asset it holds that no copied trade explains. Each has "Exit now": a guided withdraw-then-sell
 * from the owner's wallet (`ExitDialog`), recorded as a sale with the relay afterwards.
 *
 * Exiting never depends on the relay: locked (or with the relay down), the owner still gets Exit
 * now on every asset the vault holds on-chain (public anyway, in Balances), without entry prices.
 * The exit's state and dialog live here, above the session gate, so a session that ends while the
 * owner signs (a relay restart) never tears down a half-done exit.
 */
export function OpenTradesCard({
  view,
  me,
  isOwner,
  ownerReason,
  session,
}: {
  view: VaultView;
  me: string | null;
  isOwner: boolean;
  ownerReason: string | null;
  /** `useSession(view.owner)`: locked for everyone but the connected owner. */
  session: Session;
}) {
  const qc = useQueryClient();
  const owner = isOwner || ownerReason !== null;
  const unlocked = owner && session.status === "unlocked";
  const fundSym = fundingSymbolOf(view);

  const [exit, setExit] = useState<OpenItem | null>(null);
  /** The asset of the running exit, readable from the dialog's callbacks before a re-render. */
  const exitRef = useRef<OpenItem | null>(null);
  exitRef.current = exit;
  const [exitOpen, setExitOpen] = useState(false);
  /** Each opening starts a fresh flow. */
  const [opened, setOpened] = useState(0);
  /** Set when the dialog sells an asset an earlier exit withdrew ("Sell XLM from your wallet"). */
  const [resume, setResume] = useState<PendingExit | null>(null);
  const [done, setDone] = useState<ExitDone | null>(null);
  const canExit = isOwner && !!me;

  // Exits kept in this browser (round 4, decision 2): withdrawn but not sold, or sold but not recorded.
  const kept = usePendingExits(view.vault, canExit ? me : null);
  /** How recording each sale stands, by withdrawal; and the entries seen this visit (kept after they are settled). */
  const [records, setRecords] = useState<Record<string, ExitRecord>>({});
  const [seen, setSeen] = useState<Record<string, PendingExit>>({});
  const posting = useRef(new Set<string>());
  const tried = useRef(new Set<string>());

  const post = useCallback(
    async (e: { withdrawTx: string; saleTx: string }, prompt: boolean) => {
      if (posting.current.has(e.withdrawTx)) return;
      posting.current.add(e.withdrawTx);
      tried.current.add(e.withdrawTx);
      setRecords((r) => ({ ...r, [e.withdrawTx]: { state: "recording" } }));
      const r = await recordExit(view.vault, { withdrawTx: e.withdrawTx, saleTx: e.saleTx }, session, { prompt });
      posting.current.delete(e.withdrawTx);
      setRecords((rs) => ({ ...rs, [e.withdrawTx]: r }));
      // Recorded, or refused in a way a retry cannot change: this browser forgets it.
      if (exitRecordFinal(r)) removePendingExit(e.withdrawTx);
      if (r.state === "recorded") {
        const refresh = () => void qc.invalidateQueries({ queryKey: ["relay", "vaults", view.vault] });
        refresh();
        // Pending: the relay's index reads the withdrawal within a minute or so; look again then.
        if (r.pending) for (const ms of [20_000, 60_000]) setTimeout(refresh, ms);
      }
    },
    [view.vault, session, qc],
  );

  // The owner's next unlocked visit: record every kept sale once, without asking the wallet.
  const unlockedNow = owner && session.status === "unlocked";
  useEffect(() => {
    if (!unlockedNow || !canExit) return;
    for (const e of kept) {
      if (!e.saleTx || tried.current.has(e.withdrawTx)) continue;
      setSeen((s) => (s[e.withdrawTx] ? s : { ...s, [e.withdrawTx]: e }));
      void post({ withdrawTx: e.withdrawTx, saleTx: e.saleTx }, false);
    }
  }, [unlockedNow, canExit, kept, post]);

  const onWithdrawn = useCallback(
    (w: { withdrawTx: string; amount: bigint }) => {
      setDone((d) => (d ? { ...d, withdrawTx: w.withdrawTx } : d));
      const item = exitRef.current;
      if (!item || !me) return;
      savePendingExit({
        vault: view.vault,
        owner: me,
        asset: item.asset,
        symbol: item.symbol,
        decimals: item.decimals,
        amount: w.amount.toString(),
        withdrawTx: w.withdrawTx,
        saleTx: null,
        copied: item.position !== null,
        at: Date.now(),
      });
    },
    [view.vault, me],
  );

  const onSold = useCallback(
    (s: { withdrawTx: string; saleTx: string; received: bigint | null }) => {
      // Kept first, then posted: a reload from here on still records it on the next visit.
      tried.current.add(s.withdrawTx);
      setPendingExitSale(s.withdrawTx, s.saleTx);
      setDone((d) => (d ? { ...d, received: s.received, sold: true, saleTx: s.saleTx, withdrawTx: s.withdrawTx } : d));
      void post({ withdrawTx: s.withdrawTx, saleTx: s.saleTx }, false);
    },
    [post],
  );

  const startExit = (item: OpenItem, from: PendingExit | null) => {
    setExit(item);
    setResume(from);
    setOpened((n) => n + 1);
    setDone({ symbol: item.symbol, copied: from ? from.copied : item.position !== null, fundSym, received: null, sold: false, saleTx: null, withdrawTx: from?.withdrawTx ?? "" });
    setExitOpen(true);
  };

  const record = done?.withdrawTx ? (records[done.withdrawTx] ?? null) : null;
  /** The exit this visit's banner or dialog speaks for: the lists below leave it out. */
  const current = done?.withdrawTx ?? null;
  const routeOf = (asset: string) => (view.state && view.state.policy.fundingAsset ? exitRoute(view.state.policy.venues, asset, view.state.policy.fundingAsset) : null);
  const toSell = kept.filter((e) => !e.saleTx && routeOf(e.asset) !== null && !(exitOpen && e.withdrawTx === current));
  const toRecord = [...kept.filter((e) => e.saleTx), ...Object.values(seen).filter((e) => !kept.some((k) => k.withdrawTx === e.withdrawTx))].filter(
    (e) => e.withdrawTx !== current,
  );

  /** After the dialog: back to the button when it is still there, else to this section's heading. */
  const finalFocus = useCallback(() => {
    const button = exit ? document.querySelector<HTMLElement>(`#open-trades [data-testid="exit-now"][data-asset="${exit.symbol}"]`) : null;
    if (button && !button.hasAttribute("disabled")) return button;
    const heading = document.getElementById("open-trades-title");
    heading?.setAttribute("tabindex", "-1");
    return heading ?? true;
  }, [exit]);

  const exitButton = (item: OpenItem) =>
    item.held === 0n ? (
      <span className="text-xs text-muted-foreground" data-testid="position-emptied">
        The vault holds none of it now. Sigmax&apos;s record lists it under History within a minute or two.
      </span>
    ) : (item.held ?? 0n) > 0n ? (
      <>
        <Button
          variant="outline"
          onClick={() => startExit(item, null)}
          disabled={!canExit}
          data-testid="exit-now"
          data-asset={item.symbol}
        >
          <LogOutIcon data-icon="inline-start" aria-hidden="true" />
          Exit now
        </Button>
        <span className="text-xs text-muted-foreground">{ownerReason ?? `Withdraw the ${item.symbol}, then sell it for ${fundSym} from your wallet.`}</span>
      </>
    ) : undefined;

  const description = unlocked
    ? "Each trade this vault is in now: its entries, the average entry price, and how it is doing at the Reflector price."
    : owner
      ? "Only you can see this vault's open trades."
      : undefined;
  // Locked or a visitor: why the open trades are not listed, beside the title.
  const hint = unlocked ? null : owner ? (
    <Hint label="open trades">Copied swaps are public on Stellar; Sigmax simply does not list them for anyone else.</Hint>
  ) : (
    <Hint label="open trades">Copied swaps are on Stellar for anyone to read on an explorer; Sigmax does not list the open ones.</Hint>
  );
  const title = hint ? (
    <span className="inline-flex items-center gap-1">
      Open trades
      {hint}
    </span>
  ) : (
    "Open trades"
  );

  return (
    <Section id="open-trades" title={title} description={description} data-testid="open-trades">
      {owner && done && !exitOpen && done.withdrawTx && (done.sold || routeOf(exit?.asset ?? "") === null) && (
        <ExitBanner done={done} record={record} onDismiss={() => setDone(null)} onAgain={(p) => done.saleTx && void post({ withdrawTx: done.withdrawTx, saleTx: done.saleTx }, p)} />
      )}
      {canExit && toRecord.length > 0 && (
        <PendingRecords
          entries={toRecord}
          records={records}
          locked={session.status !== "unlocked"}
          unlocking={session.status === "unlocking"}
          onRecord={(e, prompt) => e.saleTx && void post({ withdrawTx: e.withdrawTx, saleTx: e.saleTx }, prompt)}
          onUnlock={() => void session.start()}
          onDismiss={(e) => setSeen((s) => {
            const next = { ...s };
            delete next[e.withdrawTx];
            return next;
          })}
        />
      )}
      {canExit &&
        toSell.map((e) => (
          <SellLater
            key={e.withdrawTx}
            entry={e}
            fundSym={fundSym}
            onSell={() => startExit({ asset: e.asset, symbol: e.symbol, decimals: e.decimals, held: BigInt(e.amount), position: null }, e)}
            onKeep={() => removePendingExit(e.withdrawTx)}
          />
        ))}

      {unlocked ? (
        <OwnerTrades view={view} session={session} exitButton={exitButton} />
      ) : owner ? (
        <>
          <Unlock session={session} />
          <LockedHoldings view={view} exitButton={exitButton} />
        </>
      ) : (
        <p className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="open-trades-private">
          <LockIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{OWNER_ONLY_OPEN}</span>
        </p>
      )}

      {owner && exit && me && (
        <ExitDialog
          key={`${exit.asset}-${opened}`}
          view={view}
          item={exit}
          me={me}
          open={exitOpen}
          onOpenChange={(o) => {
            setExitOpen(o);
            // A dialog closed before anything was withdrawn leaves nothing to report.
            if (!o) setDone((d) => (d && d.withdrawTx ? d : null));
          }}
          onSold={onSold}
          onWithdrawn={onWithdrawn}
          record={record}
          onRecordAgain={(p) => done?.saleTx && void post({ withdrawTx: done.withdrawTx, saleTx: done.saleTx }, p)}
          finalFocus={finalFocus}
          resume={resume ? { withdrawTx: resume.withdrawTx, amount: BigInt(resume.amount) } : undefined}
          copied={resume ? resume.copied : undefined}
        />
      )}
    </Section>
  );
}

/** The owner, locked: one signature shows the open trades (and the signals not copied). */
function Unlock({ session }: { session: Session }) {
  const busy = session.status === "unlocking";
  const canSign = useCanSignMessages();
  if (!canSign) return <NoMessageSigning what="your open trades" />;
  return (
    <div className="flex flex-col items-start gap-3" data-testid="open-trades-locked">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button onClick={() => void session.start()} disabled={busy} data-testid="unlock-open-trades">
          {busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <LockIcon data-icon="inline-start" aria-hidden="true" />}
          {busy ? "Waiting for your wallet…" : "Show my open trades"}
        </Button>
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          One signature: it moves no funds and signs no transaction.
          <Hint label="showing your open trades">Your wallet signs one message to prove it owns this vault. The view stays open in this tab.</Hint>
        </span>
      </div>
      {session.error && (
        <p role="alert" className="text-sm text-danger" data-testid="unlock-error">
          {session.error}
        </p>
      )}
    </div>
  );
}

/**
 * The owner, locked: what the vault holds on-chain besides its funding asset (public, as in
 * Balances), each with Exit now, so leaving never waits for the relay. No entry price here.
 */
function LockedHoldings({ view, exitButton }: { view: VaultView; exitButton: (item: OpenItem) => React.ReactNode }) {
  const items = openItems([], view.balances, viewAssets(view), view.state?.policy.fundingAsset);
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-3 border-t pt-4" data-testid="locked-holdings">
      <h3 className="text-sm font-semibold">In the vault now</h3>
      {items.map((i) => (
        <HeldAssetCard key={i.asset} item={i} view={view} mode="locked" actions={exitButton(i)} />
      ))}
    </div>
  );
}

function OwnerTrades({ view, session, exitButton }: { view: VaultView; session: Session; exitButton: (item: OpenItem) => React.ReactNode }) {
  const q = useVaultPositions(view.vault, "open", { session });
  const assets = viewAssets(view);
  const funding = view.state?.policy.fundingAsset;
  // A failed read still lists the on-chain holdings, with Exit now: leaving never waits for the relay.
  const items = openItems(q.data ?? [], view.balances, assets, funding);
  const trades = items.filter((i) => i.position);
  const held = items.filter((i) => !i.position);

  return (
    <>
      <div className="-mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{q.isSuccess && trades.length ? `${plural(trades.length, "open trade")}. Only you see them.` : "Only you see this."}</span>
        <Button variant="ghost" size="sm" className="-mr-2.5 h-7 text-xs" onClick={session.end} data-testid="lock-open-trades">
          <LockIcon data-icon="inline-start" aria-hidden="true" />
          Hide again
        </Button>
      </div>

      {q.isPending ? (
        <LoadingState label="Loading open trades…" rows={3} />
      ) : q.isError && q.error instanceof RelayError && q.error.status === 503 ? (
        <StillReading onRetry={() => void q.refetch()} />
      ) : q.isError ? (
        <ErrorState title="Open trades could not be loaded" error={q.error} onRetry={() => void q.refetch()} />
      ) : trades.length === 0 && held.length === 0 ? (
        <NoOpenTrades compact />
      ) : null}

      {!q.isPending && !q.isError && trades.length === 0 && held.length > 0 && <p className="text-sm text-muted-foreground">No open copied trade.</p>}

      {!q.isError &&
        trades.map((i) => <VaultPositionCard key={i.position!.id} position={i.position!} held={i.held} actions={exitButton(i)} valueUsd={<HoldingUsd item={i} view={view} />} />)}

      {held.length > 0 && !q.isPending && (
        <div className={cn("flex flex-col gap-3", trades.length > 0 && "border-t pt-4")}>
          <h3 className="text-sm font-semibold">Also in the vault</h3>
          {held.map((i) => (
            <HeldAssetCard key={i.asset} item={i} view={view} mode={q.isSuccess && q.data !== null ? "known" : "unreadable"} actions={exitButton(i)} />
          ))}
        </div>
      )}
    </>
  );
}

/** "You exited XLM: sold for 0.5857 USDC", with the sale's transaction and how recording went; dismissible. */
function ExitBanner({ done, record, onDismiss, onAgain }: { done: ExitDone; record: ExitRecord | null; onDismiss: () => void; onAgain: (prompt: boolean) => void }) {
  const recordText =
    record?.state === "recorded"
      ? record.pending
        ? "Within a minute or two History lists it as exited, with its result."
        : "History lists it as exited, with its result."
      : record?.state === "recording"
        ? "Recording it in your History…"
        : record?.state === "unsupported"
          ? "This relay does not record exits yet, so History lists it as withdrawn."
          : record?.state === "rejected"
            ? exitRefusalText(record, done.symbol, done.copied)
            : record?.state === "failed" || record?.state === "locked"
              ? "It is not recorded in your History yet. This page tries again on your next visit."
              : "";
  return (
    <Alert variant="success" data-testid="exit-banner" data-record={record?.state ?? ""}>
      <CircleCheckIcon aria-hidden="true" />
      <AlertTitle>
        {done.sold
          ? `You exited ${done.symbol}${done.received !== null ? `: sold for ${formatToken(done.received, "detail")} ${done.fundSym}` : ""}`
          : `You withdrew your ${done.symbol} to your wallet`}
      </AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-1.5">
        <p className="flex flex-wrap items-center gap-x-2 [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2">
          {done.saleTx ? (
            <>
              Sale <TxLink hash={done.saleTx} chars={4} />
            </>
          ) : (
            <>
              Withdrawal <TxLink hash={done.withdrawTx} chars={4} />
            </>
          )}
          {recordText && <span title={record?.message}>{recordText}</span>}
        </p>
        {(record?.state === "failed" || record?.state === "locked") && (
          <Button size="sm" variant="outline" onClick={() => onAgain(record.state === "locked")} data-testid="exit-banner-record">
            {record.state === "locked" ? "Sign and record it" : "Record it again"}
          </Button>
        )}
      </AlertDescription>
      <AlertAction>
        <Button size="icon-sm" variant="ghost" onClick={onDismiss} aria-label="Dismiss">
          <XIcon aria-hidden="true" />
        </Button>
      </AlertAction>
    </Alert>
  );
}

const fundingSymbolOf = (view: VaultView) => viewAssets(view).find((a) => a.token === view.state?.policy.fundingAsset)?.symbol ?? "the funding asset";

/** "about $0.60" for an open trade's on-chain holding, in the Balances card's unit. */
function HoldingUsd({ item, view }: { item: OpenItem; view: VaultView }) {
  const prices = useOraclePrices();
  if (!prices.data || item.held === null) return null;
  const v = valueUsd({ [item.asset]: item.held }, viewAssets(view).filter((a) => a.token === item.asset), prices.data).byToken[item.asset];
  return v == null ? null : (
    <>
      about <Usd value={v} />
    </>
  );
}

/** An asset the vault holds that no open copied trade explains: the amount and its value, no entry price. */
function HeldAssetCard({ item, view, mode, actions }: { item: OpenItem; view: VaultView; mode: "known" | "unreadable" | "locked"; actions?: React.ReactNode }) {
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
        {mode === "known"
          ? "Not from a copied trade Sigmax has read: you deposited it, or a trade before Sigmax's history left it. It has no entry price, so no change is shown."
          : mode === "locked"
            ? "Held by the vault now, as Balances shows. Show your open trades for its entry price and how it is doing; you can exit it either way."
            : "Sigmax cannot read this vault's trades right now, so no entry price or change is shown for it."}
      </p>
      {actions && <div className="flex flex-wrap items-center gap-2 border-t pt-3">{actions}</div>}
    </article>
  );
}
