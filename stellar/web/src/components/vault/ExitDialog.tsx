import { scValToNative } from "@stellar/stellar-sdk";
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";

import { testFundsKey, TestFunds, useTestFunds } from "@/components/sigmax/TestFunds";
import { TxSteps, type TxStep } from "@/components/sigmax/TxSteps";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { chain } from "@/lib/deployment";
import { formatBps, formatToken } from "@/lib/format";
import {
  DEFAULT_EXIT_SLIPPAGE_BPS,
  EXIT_SLIPPAGE_BPS,
  exitMinOut,
  exitRefusalText,
  exitRoute,
  pauseCall,
  pickExitSlippage,
  pk,
  sellCall,
  useOraclePrices,
  usePoolSaleQuote,
  viewAssets,
  withdrawCall,
  type ExitRecord,
} from "@/lib/portfolio";
import type { OpenItem } from "@/lib/positions";
import { qk, useTokenBalance } from "@/lib/queries";
import { useTx, type TxRun } from "@/lib/tx";
import { cn } from "@/lib/utils";
import type { VaultView } from "@/lib/vault";

type StepId = "withdraw" | "sell" | "pause";

const MAX_SLIPPAGE_BPS = Math.max(...EXIT_SLIPPAGE_BPS);

/**
 * "Exit now" for the vault's owner, as a guided dialog: the deployed vault cannot swap for its
 * owner, so the exit is, when asked, (0) pause copying first (so no signal buys the asset back
 * while the owner signs), (1) withdraw the asset's whole holding to the owner's wallet, then
 * (2) sell exactly that amount for the funding asset from the wallet, through the vault's own
 * allowlisted pool, with a minimum output from the Reflector price less a slippage. Step 2 can be
 * turned off to keep the asset ("Withdraw only").
 *
 * Slippage (round 4, decision 1): the dialog reads the pool's own quote first and preselects the
 * smallest option (up to 5%) whose minimum that quote meets, saying why ("the pool pays about X%
 * under the Reflector price right now"). The choice is fixed from the first quote; a later quote
 * that no longer meets it shows a warning instead of moving it silently. When no option meets the
 * quote, it says so and offers "Withdraw only". A failed sale keeps the slippage control: it
 * re-quotes, picks again from the fresh quote, and "Try again" sells at the minimum shown then.
 *
 * `resume`: sell only, for an asset an earlier Exit now withdrew but did not sell (it is in the
 * wallet now): one signature, at most the amount that withdrawal took out.
 *
 * `onWithdrawn` and `onSold` fire as each transaction confirms (before any re-render), so the
 * caller can keep them in this browser at once; `onSold` hands both transactions over for the
 * relay's record (`record` is how that stands). The receipt says where the money is and what is
 * left in the vault, read from the chain.
 *
 * The dialog owns its own `useTx`, so the Funds card's status line never shows these steps, and
 * the target is captured when it opens: the card behind it disappears once the withdrawal lands.
 *
 * Test hooks: `[data-testid="exit-dialog"]`, `exit-sell` / `exit-pause` checkboxes, slippage
 * toggles `exit-slippage-<bps>`, `exit-slippage-why` (why that choice), `[data-testid="exit-min-out"][data-min-out]`
 * (base units; empty until the pool's quote is read), `[data-testid="exit-quote"][data-quote]`,
 * `exit-quote-short` (the live quote is under the chosen minimum), `exit-none-clears` with
 * `exit-withdraw-only`, `exit-start`, the steps `tx-withdraw` / `tx-sell` / `tx-pause` with
 * `data-stage`, `exit-retry` / `exit-keep` after a failure, `[data-testid="exit-done"]` with
 * `data-received` (base units) once finished, `exit-left` (what the vault still holds) and
 * `exit-record[data-state]`.
 */
export function ExitDialog({
  view,
  item,
  me,
  open,
  onOpenChange,
  onWithdrawn,
  onSold,
  record,
  onRecordAgain,
  finalFocus,
  resume,
  copied = item.position !== null,
}: {
  view: VaultView;
  item: OpenItem;
  me: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The withdrawal is confirmed (the asset is in the wallet now): its transaction and the amount it took out. */
  onWithdrawn?: (w: { withdrawTx: string; amount: bigint }) => void;
  /** The sale is confirmed: both transactions, for the caller to record the exit with the relay. */
  onSold?: (sale: { withdrawTx: string; saleTx: string; received: bigint | null }) => void;
  /** How recording the exit stands (null: not asked yet). */
  record?: ExitRecord | null;
  /** Try recording again (`prompt`: the session ended, ask the wallet once more). */
  onRecordAgain?: (prompt: boolean) => void;
  /** Where focus goes when the dialog closes (default: back to the button that opened it). */
  finalFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | boolean | null);
  /** Sell only what an earlier withdrawal took out (the asset is in the wallet). */
  resume?: { withdrawTx: string; amount: bigint };
  /** The asset was a copied trade's (default: `item` has a relay position). */
  copied?: boolean;
}) {
  const id = useId();
  const tx = useTx();
  const policy = view.state?.policy;
  const funding = policy?.fundingAsset;
  const fundingCfg = viewAssets(view).find((a) => a.token === funding);
  const fundSym = fundingCfg?.symbol ?? "the funding asset";
  const route = policy && funding ? exitRoute(policy.venues, item.asset, funding) : null;
  const prices = useOraclePrices();
  const trust = useTestFunds(me, fundingCfg?.symbol ?? "");
  const needsTrust = trust.applies && (trust.stage === "fund" || trust.stage === "trust");
  const wallet = useTokenBalance(item.asset, resume ? me : null);

  const [sell, setSell] = useState(route !== null);
  const [pause, setPause] = useState(false);
  /** The owner's own choice; null: the one the pool's quote picks. */
  const [userSlip, setUserSlip] = useState<number | null>(null);
  /** The quote the choice is picked from: the first one read (or the fresh one after a failed sale). */
  const [basis, setBasis] = useState<bigint | null>(null);
  const [current, setCurrent] = useState<StepId | null>(null);
  const [results, setResults] = useState<Partial<Record<StepId, TxRun>>>({});
  const [withdrawn, setWithdrawn] = useState<bigint | null>(resume?.amount ?? null);
  const [received, setReceived] = useState<bigint | null>(null);
  const [sentMin, setSentMin] = useState<bigint | null>(null);
  const [stopped, setStopped] = useState(false);
  /** What the vault holds after the exit, read from the chain for the receipt. */
  const [left, setLeft] = useState<{ asset: bigint; funding: bigint } | null>(null);
  const plan = useRef<StepId[]>([]);
  /** The withdrawn amount and transaction, readable in the sale's `send` before React re-renders. */
  const withdrawnRef = useRef<bigint | null>(resume?.amount ?? null);
  const withdrawTxRef = useRef<string | null>(resume?.withdrawTx ?? null);
  /** The amount and minimum shown when the owner started (or retried): the sale never asks for less. */
  const shownRef = useRef<{ amount: bigint; min: bigint } | null>(null);

  // Keep a failed step's run (a failure stops the flow, so it is rendered and seen here).
  useEffect(() => {
    const run = tx.run;
    if (run && run.phase === "failed" && (run.action === "withdraw" || run.action === "sell" || run.action === "pause")) {
      setResults((r) => (r[run.action as StepId] === run ? r : { ...r, [run.action]: run }));
    }
  }, [tx.run]);

  const amount = withdrawn ?? item.held ?? 0n;
  const feeBps = route?.feeBps ?? 0;
  const pIn = prices.data?.bySymbol[item.symbol];
  const pOut = fundingCfg ? prices.data?.bySymbol[fundingCfg.symbol] : undefined;
  const priced = pIn !== undefined && pOut !== undefined && !!fundingCfg;
  const minAt = (bps: number) =>
    priced ? exitMinOut({ amountIn: amount, priceIn: pIn!, priceOut: pOut!, decimalsIn: item.decimals, decimalsOut: fundingCfg!.decimals, slippageBps: bps, feeBps }) : null;

  const started = current !== null;
  const busy = tx.busy;
  const failedStep = plan.current.find((s) => results[s]?.phase === "failed");
  const sellFailed = failedStep === "sell" && !busy;

  // The pool's own quote, read live while the owner decides (and again after a failed sale).
  const quote = usePoolSaleQuote({
    asset: item.asset,
    funding: funding ?? "",
    amount,
    route,
    enabled: !!route && !!funding && sell,
    refetchMs: open && (!started || sellFailed) && !busy ? 20_000 : false,
  });
  /** The pool's token order does not match the policy: this app will not sell through it. */
  const orderBad = quote.data === null && !!route && amount > 0n;
  const live = quote.data ?? null;

  // Fix the choice to the first quote read, so a refetch never moves it silently.
  useEffect(() => {
    if (basis === null && live !== null && !quote.isFetching) setBasis(live);
  }, [basis, live, quote.isFetching]);

  const pickFrom = (q: bigint | null) =>
    q !== null && priced ? pickExitSlippage({ quote: q, amountIn: amount, priceIn: pIn!, priceOut: pOut!, decimalsIn: item.decimals, decimalsOut: fundingCfg!.decimals, feeBps }) : null;
  const pick = pickFrom(basis ?? live);
  const livePick = pickFrom(live);
  const slippage = userSlip ?? (pick ? (pick.bps ?? MAX_SLIPPAGE_BPS) : DEFAULT_EXIT_SLIPPAGE_BPS);
  const minOut = minAt(slippage);
  /** The minimum is shown (and testable) once the quote is read, or could not be. */
  const quoteSettled = quote.data !== undefined || quote.isError;
  const quoteShort = sell && live !== null && minOut !== null && live < minOut;
  /** Not even the largest option meets the pool's live quote: a sale now would fail. */
  const noneClears = sell && livePick !== null && livePick.bps === null;

  const walletShort = !!resume && wallet.data !== undefined && wallet.data < amount;
  const doneAll = started && !busy && plan.current.every((s) => results[s]?.phase === "confirmed");
  const sellBlocked = sell && (!route || orderBad || needsTrust || minOut === null || minOut <= 0n || quoteShort || walletShort);
  const canStart = !started && amount > 0n && !sellBlocked && !(sell && (quote.isPending || !quoteSettled));
  const canRetrySell = sellFailed && !sellBlocked && !quote.isFetching && minOut !== null;

  // After a failed sale: read the pool again and pick again from what it pays now.
  const failedOnce = useRef<TxRun | null>(null);
  useEffect(() => {
    const run = results.sell;
    if (!sellFailed || !run || failedOnce.current === run) return;
    failedOnce.current = run;
    setBasis(null);
    setUserSlip(null);
    void quote.refetch();
  }, [sellFailed, results.sell, quote]);

  const amountText = `${formatToken(amount, "detail")} ${item.symbol}`;

  /**
   * Run one step and keep its outcome. A confirmed run is recorded here, not from `tx.run`: the next
   * step starts in the same tick, so React may never render the confirmed state in between.
   */
  async function runStep(step: StepId): Promise<boolean> {
    setCurrent(step);
    const r = await sendStep(step);
    if (r) setResults((prev) => ({ ...prev, [step]: { action: step, label: step, doneText: "", phase: "confirmed", hash: r.hash } }));
    return r !== null;
  }

  async function sendStep(step: StepId) {
    if (step === "withdraw") {
      return tx.start({
        action: "withdraw",
        label: `Withdraw ${amountText} to your wallet`,
        doneText: `Withdrew ${item.symbol} to your wallet.`,
        send: async (signer, source) => {
          const fresh = await chain.tokenBalance(item.asset, view.vault);
          if (fresh <= 0n) throw new Error(`The vault holds no ${item.symbol} any more.`);
          withdrawnRef.current = fresh;
          setWithdrawn(fresh);
          const c = withdrawCall(view.vault, item.asset, fresh, source);
          return chain.invoke(source, signer, c.contract, c.method, c.args);
        },
        onConfirmed: (res) => {
          withdrawTxRef.current = res.hash;
          if (withdrawnRef.current !== null) onWithdrawn?.({ withdrawTx: res.hash, amount: withdrawnRef.current });
        },
        invalidate: [qk.vault(view.vault), qk.balance(item.asset, me), ["relay", "vaults", view.vault], pk.summary(view.vault)],
      });
    }
    if (step === "sell") {
      return tx.start({
        action: "sell",
        label: `Sell ${item.symbol} for ${fundSym}`,
        doneText: `Sold ${item.symbol} for ${fundSym}.`,
        send: async (signer, source) => {
          const amt = withdrawnRef.current;
          if (!route || !funding || amt === null || amt <= 0n) throw new Error("Nothing was withdrawn to sell.");
          // The minimum the owner saw before signing, for the amount actually withdrawn.
          const shown = shownRef.current;
          if (!shown || shown.min <= 0n || shown.amount <= 0n) throw new Error("No minimum was set for this sale.");
          const min = amt === shown.amount ? shown.min : (shown.min * amt) / shown.amount;
          if (min <= 0n) throw new Error("No minimum could be set for this sale.");
          setSentMin(min);
          const c = sellCall(source, route, item.asset, funding, amt, min);
          return chain.invoke(source, signer, c.contract, c.method, c.args);
        },
        onConfirmed: (res) => {
          let got: bigint | null = null;
          try {
            if (res.returnValue) got = BigInt(scValToNative(res.returnValue) as bigint);
          } catch {
            // The pool's answer is a convenience; the wallet balance is the truth.
          }
          setReceived(got);
          const w = withdrawTxRef.current;
          if (w) onSold?.({ withdrawTx: w, saleTx: res.hash, received: got });
        },
        invalidate: [qk.balance(item.asset, me), ...(funding ? [qk.balance(funding, me)] : []), testFundsKey(me, fundingCfg?.symbol ?? "")],
      });
    }
    const c = pauseCall(view.vault);
    return tx.start({
      action: "pause",
      label: "Pause copying",
      doneText: "Copying is paused.",
      send: (signer, source) => chain.invoke(source, signer, c.contract, c.method, c.args),
      invalidate: [qk.vault(view.vault)],
    });
  }

  async function runFrom(steps: StepId[]) {
    for (const s of steps) {
      if (!(await runStep(s))) return;
    }
  }

  /** Pause first when asked: a signal that lands while the owner signs cannot buy the asset back. */
  const planOf = (): StepId[] => (resume ? ["sell"] : [...(pause && !view.paused ? (["pause"] as const) : []), "withdraw", ...(sell ? (["sell"] as const) : [])]);

  const start = () => {
    shownRef.current = minOut !== null ? { amount, min: minOut } : null;
    plan.current = planOf();
    setStopped(false);
    void runFrom(plan.current);
  };
  const retry = async () => {
    if (!failedStep) return;
    if (failedStep === "sell") {
      // Re-quote: sell only at a minimum the pool still pays.
      const fresh = (await quote.refetch()).data ?? null;
      if (fresh === null || minOut === null || fresh < minOut) return;
      shownRef.current = { amount, min: minOut };
    }
    setResults((r) => ({ ...r, [failedStep]: undefined }));
    tx.reset();
    void runFrom(plan.current.slice(plan.current.indexOf(failedStep)));
  };
  /** Stop after a failed sale: the asset stays in the wallet (a pause asked for ran first). */
  const keepAsset = () => {
    plan.current = plan.current.filter((s) => s !== "sell");
    setStopped(true);
    setResults((r) => ({ ...r, sell: undefined }));
    tx.reset();
  };

  // Once every step is done: what the vault still holds, from the chain (a signal may have bought again).
  useEffect(() => {
    if (!doneAll || left || !funding || resume) return;
    let alive = true;
    void Promise.all([chain.tokenBalance(item.asset, view.vault), chain.tokenBalance(funding, view.vault)])
      .then(([asset, fund]) => alive && setLeft({ asset, funding: fund }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [doneAll, left, funding, item.asset, view.vault, resume]);

  const steps: TxStep[] = (started ? plan.current : planOf()).map((s) => {
    const r = results[s as StepId] ?? (tx.run?.action === s ? tx.run : undefined);
    const title =
      s === "withdraw"
        ? `Withdraw ${amountText} from the vault to your wallet`
        : s === "sell"
          ? `Sell ${resume ? `${amountText} ` : "it "}for at least ${minOut === null ? "…" : formatToken(sentMin ?? shownRef.current?.min ?? minOut, "detail")} ${fundSym}`
          : "Pause copying";
    return { id: s, title, phase: r?.phase ?? "idle", hash: r?.hash, problem: r?.problem, note: s === "sell" ? "From your wallet, through the vault's own pool" : undefined };
  });

  const close = (o: boolean) => {
    if (!o && busy) return;
    onOpenChange(o);
  };

  const sold = plan.current.includes("sell");
  const willSell = started ? sold : sell;
  const signatures = resume ? "one signature" : willSell ? "two signatures" : "one signature";

  const slippageBlock = sell && route && (
    <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3" data-testid="exit-slippage">
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium" id={`${id}-slip`}>
          Slippage on top of the pool&apos;s {formatBps(feeBps)} fee
        </span>
        <ToggleGroup
          aria-labelledby={`${id}-slip`}
          variant="outline"
          spacing={0}
          value={[String(slippage)]}
          onValueChange={(v) => v[0] && setUserSlip(Number(v[0]))}
          className="flex-wrap"
        >
          {EXIT_SLIPPAGE_BPS.map((b) => (
            <ToggleGroupItem key={b} value={String(b)} className="min-w-14" data-testid={`exit-slippage-${b}`} disabled={busy}>
              {formatBps(b)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {pick && pick.gapBps !== null && (
          <p className="text-xs text-muted-foreground" data-testid="exit-slippage-why" data-picked={pick.bps ?? ""}>
            {pick.gapBps > 0
              ? `The pool pays about ${formatBps(pick.gapBps)} under the Reflector price right now, its ${formatBps(feeBps)} fee included`
              : "The pool pays about the Reflector price right now, its fee included"}
            {pick.bps !== null ? `, so ${formatBps(pick.bps)} is the smallest slippage that sells.` : "."}
          </p>
        )}
      </div>
      <p className="text-sm" data-testid="exit-min-out" data-min-out={quoteSettled ? (minOut?.toString() ?? "") : ""}>
        You receive at least{" "}
        <span className="font-semibold tabular-nums">{minOut === null || !quoteSettled ? (prices.isError ? "—" : "…") : `${formatToken(minOut, "detail")} ${fundSym}`}</span>
        <span className="text-muted-foreground">
          : the Reflector price, less {formatBps(feeBps + slippage)}. If the pool would pay less, nothing is sold and the {item.symbol} stays in your wallet.
        </span>
      </p>
      {live !== null && (
        <p className="text-xs text-muted-foreground" data-testid="exit-quote" data-quote={live.toString()}>
          The pool pays about <span className="tabular-nums">{formatToken(live, "detail")}</span> {fundSym} right now.
        </p>
      )}
      {quote.isError && <p className="text-sm text-danger">The pool&apos;s quote could not be read. Try again in a minute.</p>}
      {prices.isError && <p className="text-sm text-danger">The Reflector price could not be read, so no minimum can be set. Try again in a minute.</p>}
      {orderBad && <p className="text-sm text-danger">The pool&apos;s token order does not match the vault&apos;s policy, so this app will not sell through it.</p>}
      {noneClears ? (
        // Also `exit-quote-short`: the chosen minimum is above the quote, as when a smaller option is picked.
        <div data-testid="exit-quote-short" data-none-clears="true">
        <Alert variant="warning" role="none" data-testid="exit-none-clears">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>The pool pays too little to sell right now</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <p>
              {livePick?.gapBps != null ? `It pays about ${formatBps(livePick.gapBps)} under the Reflector price, ` : "It pays "}more than even {formatBps(MAX_SLIPPAGE_BPS)} slippage covers,
              so a sale now would fail.{" "}
              {resume ? "Keep the XLM in your wallet and try again later." : `You can withdraw the ${item.symbol} only and sell it later from this vault's page, or wait for the pool to move.`}
            </p>
            {!resume && !started && (
              <Button size="sm" variant="outline" onClick={() => setSell(false)} data-testid="exit-withdraw-only">
                Withdraw only
              </Button>
            )}
          </AlertDescription>
        </Alert>
        </div>
      ) : (
        quoteShort && (
          <Alert variant="warning" role="none" data-testid="exit-quote-short">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertTitle>The pool pays less than your minimum right now</AlertTitle>
            <AlertDescription>
              The sale would fail.{" "}
              {livePick?.bps != null ? `Choose ${formatBps(livePick.bps)} or more, or wait for the pool to move.` : "Allow more slippage, or wait for the pool to move."}
            </AlertDescription>
          </Alert>
        )
      )}
      {walletShort && (
        <p className="text-sm text-danger">
          Your wallet holds {formatToken(wallet.data ?? 0n, "detail")} {item.symbol}, less than the {amountText} withdrawn, so this sale would fail.
        </p>
      )}
      {needsTrust && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">Your wallet cannot hold {fundSym} yet. Add it first, then sell:</p>
          <TestFunds account={me} symbol={fundingCfg?.symbol} compact />
        </div>
      )}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="exit-dialog"
        data-asset={item.symbol}
        data-mode={resume ? "sell" : "exit"}
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle className="text-lg leading-snug font-semibold">{resume ? `Sell your ${item.symbol}` : `Exit ${item.symbol} now`}</DialogTitle>
          <DialogDescription>
            {resume ? (
              <>
                The {item.symbol} you withdrew from the vault is in your wallet. Selling it for {fundSym} through the vault&apos;s own pool takes {signatures}.
              </>
            ) : (
              <>
                Your vault cannot sell for you, so the exit takes {signatures} from your wallet
                {(started ? plan.current.includes("pause") : pause && !view.paused) ? ", plus one to pause copying first" : ""}.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {!started && (
          <div className="flex flex-col gap-4">
            {!resume && (
              <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
                <li>
                  Withdraw all of the vault&apos;s {item.symbol} (<span className="tabular-nums">{amountText}</span>) to your wallet.
                </li>
                <li className={cn(!sell && "text-muted-foreground line-through")}>
                  Sell exactly that {item.symbol} for {fundSym} from your wallet, through the same pool the vault trades on.
                </li>
              </ol>
            )}
            {resume && (
              <p className="text-sm">
                Sell <span className="tabular-nums">{amountText}</span>, exactly what the withdrawal took out, and nothing else from your wallet.
              </p>
            )}

            {!resume &&
              (route ? (
                <Field orientation="horizontal">
                  <Checkbox id={`${id}-sell`} checked={sell} onCheckedChange={(c) => setSell(c === true)} data-testid="exit-sell" />
                  <FieldContent>
                    <FieldLabel htmlFor={`${id}-sell`}>Sell it for {fundSym}</FieldLabel>
                    <FieldDescription>Turn this off to keep the {item.symbol} in your wallet: step 2 is skipped, and this page offers the sale later.</FieldDescription>
                  </FieldContent>
                </Field>
              ) : (
                <p className="text-sm text-muted-foreground">
                  The vault&apos;s policy lists no pool that trades {item.symbol} for {fundSym}, so this app only withdraws it. You can sell it in your wallet afterwards.
                </p>
              ))}

            {slippageBlock}

            {!resume && !view.paused && (
              <Field orientation="horizontal">
                <Checkbox id={`${id}-pause`} checked={pause} onCheckedChange={(c) => setPause(c === true)} data-testid="exit-pause" />
                <FieldContent>
                  <FieldLabel htmlFor={`${id}-pause`}>Also pause copying</FieldLabel>
                  <FieldDescription>
                    Copying keeps running after the exit: the leader&apos;s next signal can buy {item.symbol} again with the {fundSym} left in the vault. Pausing stops that
                    until you resume, and it runs first, so nothing is bought back while you sign.
                  </FieldDescription>
                </FieldContent>
              </Field>
            )}
          </div>
        )}

        {started && <TxSteps steps={steps} data-testid="exit-steps" />}

        {sellFailed && (
          <div className="flex flex-col gap-2" data-testid="exit-sell-again">
            <p className="text-sm">
              The {item.symbol} is in your wallet. {resume ? "" : "Nothing else changes: "}check the pool&apos;s price below and try the sale again, or keep the {item.symbol}.
            </p>
            {slippageBlock}
          </div>
        )}

        {doneAll && (
          <Alert variant="success" role="none" data-testid="exit-done" data-received={received?.toString() ?? ""} data-min-sent={sentMin?.toString() ?? ""} data-withdrawn={withdrawn?.toString() ?? ""}>
            <CircleCheckIcon aria-hidden="true" />
            <AlertTitle>{sold ? `You sold your ${item.symbol}` : `The ${item.symbol} is in your wallet`}</AlertTitle>
            <AlertDescription className="flex flex-col gap-1.5">
              <p>
                {sold
                  ? received !== null
                    ? `The pool paid ${formatToken(received, "detail")} ${fundSym} into your wallet, not the vault (at least ${formatToken(sentMin ?? 0n, "detail")} was required).`
                    : `The ${fundSym} is in your wallet, not the vault.`
                  : stopped
                    ? `Nothing was sold: the ${item.symbol} stays in your wallet. This vault's page offers the sale again.`
                    : `You kept it: sell it from this vault's page or in your wallet whenever you like.`}{" "}
                {resume ? "" : plan.current.includes("pause") || view.paused ? "Copying is paused." : "Copying keeps running."}
              </p>
              {!resume && <LeftInVault left={left} symbol={item.symbol} fundSym={fundSym} paused={plan.current.includes("pause") || view.paused} />}
            </AlertDescription>
          </Alert>
        )}

        {doneAll && sold && record && <RecordLine record={record} symbol={item.symbol} copied={copied} onAgain={onRecordAgain} />}

        {!started && (
          <p className="flex gap-2 text-xs text-muted-foreground">
            <InfoIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            Sigmax never holds your funds: {resume ? "the sale is signed by your wallet and goes" : "both steps are signed by your wallet, and the sale goes"} straight from your wallet to
            the pool.
          </p>
        )}

        <DialogFooter>
          {!started ? (
            <>
              <Button variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button onClick={start} disabled={!canStart} data-testid="exit-start">
                {resume ? `Sell ${item.symbol}` : sell ? `Withdraw and sell ${item.symbol}` : `Withdraw ${item.symbol}`}
              </Button>
            </>
          ) : failedStep && !busy ? (
            <>
              {failedStep === "sell" && (
                <Button variant="outline" onClick={keepAsset} data-testid="exit-keep">
                  Keep the {item.symbol}
                </Button>
              )}
              <Button onClick={() => void retry()} disabled={failedStep === "sell" && !canRetrySell} data-testid="exit-retry">
                Try again
              </Button>
            </>
          ) : (
            <Button variant={doneAll ? "default" : "outline"} onClick={() => close(false)} disabled={busy} data-testid="exit-close">
              {doneAll ? "Done" : "Close"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What the vault still holds after the exit, and what to do with it. Nothing until it is read. */
function LeftInVault({ left, symbol, fundSym, paused }: { left: { asset: bigint; funding: bigint } | null; symbol: string; fundSym: string; paused: boolean }) {
  if (!left) return null;
  return (
    <p data-testid="exit-left" data-funding={left.funding.toString()} data-asset-left={left.asset.toString()}>
      {left.asset > 0n && (
        <span className="font-medium">
          A signal bought {symbol} again while you signed: the vault holds {formatToken(left.asset, "detail")} {symbol} now.{" "}
        </span>
      )}
      {left.funding > 0n
        ? `Your vault still holds ${formatToken(left.funding, "detail")} ${fundSym}: ${paused ? "resume copying under Copying" : "copying goes on with it"}, or withdraw it under Funds.`
        : `Your vault holds no ${fundSym} now.`}
    </p>
  );
}

/** How recording a sale reads, in words; the relay's own text stays in a `title`. Shared with the vault page's banners. */
export function recordSentence(record: ExitRecord, symbol: string, copied: boolean, where: "dialog" | "banner" = "dialog"): string {
  switch (record.state) {
    case "idle":
      return "";
    case "recording":
      return "Recording the sale in your History…";
    case "recorded":
      return record.pending
        ? `Recorded: within a minute or two History lists this ${symbol} trade as "Exited: sold from your wallet", with its result.`
        : `Recorded: History lists this ${symbol} trade as "Exited: sold from your wallet", with its result.`;
    case "unsupported":
      return `This relay does not record exits yet, so History lists the ${symbol} as withdrawn.${where === "dialog" ? " Your sale is done either way: the transactions above prove it." : ""}`;
    case "rejected":
      return `${exitRefusalText(record, symbol, copied)} Your sale is done either way.`;
    case "locked":
      return "Your private session ended before the sale was recorded. Sign once more to record it in your History; your sale is done either way.";
    case "failed":
      return "Sigmax's relay did not answer, so the sale is not in your History yet. Your sale is done; this page tries again on your next visit, or try now.";
  }
}

/** How recording the sale with Sigmax's relay went. The sale itself is done whatever this says. */
function RecordLine({ record, symbol, copied, onAgain }: { record: ExitRecord; symbol: string; copied: boolean; onAgain?: (prompt: boolean) => void }) {
  if (record.state === "idle") return null;
  const again = record.state === "failed" || record.state === "locked";
  return (
    <div role="status" className="flex flex-col items-start gap-2 text-sm text-muted-foreground" data-testid="exit-record" data-state={record.state} data-code={record.code ?? ""}>
      <p title={record.message}>{recordSentence(record, symbol, copied)}</p>
      {again && onAgain && (
        <Button size="sm" variant="outline" onClick={() => onAgain(record.state === "locked")} data-testid="exit-record-again">
          {record.state === "locked" ? "Sign and record it" : "Record it again"}
        </Button>
      )}
    </div>
  );
}
