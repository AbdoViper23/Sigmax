import { useQuery, useQueryClient } from "@tanstack/react-query";
import { scValToNative } from "@stellar/stellar-sdk";
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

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
  exitRoute,
  pauseCall,
  pk,
  sellCall,
  useOraclePrices,
  viewAssets,
  withdrawCall,
} from "@/lib/portfolio";
import type { OpenItem } from "@/lib/positions";
import { qk } from "@/lib/queries";
import { useTx, type TxRun } from "@/lib/tx";
import { cn } from "@/lib/utils";
import type { VaultView } from "@/lib/vault";

type StepId = "withdraw" | "sell" | "pause";

/**
 * "Exit now" for the vault's owner, as a guided dialog: the deployed vault cannot swap for its
 * owner, so the exit is (1) withdraw the asset's whole holding to the owner's wallet, (2) sell
 * exactly that amount for the funding asset from the wallet, through the vault's own allowlisted
 * pool, with a minimum output from the Reflector price less a slippage the owner picks, and
 * optionally (3) pause copying. Step 2 can be turned off to keep the asset.
 *
 * The dialog owns its own `useTx`, so the Funds card's status line never shows these steps, and
 * the target is captured when it opens: the card behind it disappears once the withdrawal lands.
 * Each step reads the chain as it starts (the vault's balance for step 1; step 2 sells only what
 * step 1 withdrew, never the wallet's own balance, which pays fees and the reserve).
 *
 * Test hooks: `[data-testid="exit-dialog"]`, `exit-sell` / `exit-pause` checkboxes, slippage
 * toggles `exit-slippage-<bps>`, `[data-testid="exit-min-out"][data-min-out]` (base units),
 * `exit-start`, the steps `tx-withdraw` / `tx-sell` / `tx-pause` with `data-stage`, and
 * `[data-testid="exit-done"]` with `data-received` (base units) once finished.
 */
export function ExitDialog({ view, item, me, open, onOpenChange }: { view: VaultView; item: OpenItem; me: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const id = useId();
  const qc = useQueryClient();
  const tx = useTx();
  const policy = view.state?.policy;
  const funding = policy?.fundingAsset;
  const fundingCfg = viewAssets(view).find((a) => a.token === funding);
  const fundSym = fundingCfg?.symbol ?? "the funding asset";
  const route = policy && funding ? exitRoute(policy.venues, item.asset, funding) : null;
  const prices = useOraclePrices();
  const trust = useTestFunds(me, fundingCfg?.symbol ?? "");
  const needsTrust = trust.applies && (trust.stage === "fund" || trust.stage === "trust");

  const [sell, setSell] = useState(route !== null);
  const [pause, setPause] = useState(false);
  const [slippage, setSlippage] = useState<number>(DEFAULT_EXIT_SLIPPAGE_BPS);
  const [current, setCurrent] = useState<StepId | null>(null);
  const [results, setResults] = useState<Partial<Record<StepId, TxRun>>>({});
  const [withdrawn, setWithdrawn] = useState<bigint | null>(null);
  const [received, setReceived] = useState<bigint | null>(null);
  const [sentMin, setSentMin] = useState<bigint | null>(null);
  const [stopped, setStopped] = useState(false);
  const plan = useRef<StepId[]>([]);
  /** The withdrawn amount, readable in the sale's `send` before React re-renders. */
  const withdrawnRef = useRef<bigint | null>(null);
  /** The amount and minimum shown when the owner started: the sale never asks for less. */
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
  const minOut =
    pIn !== undefined && pOut !== undefined && fundingCfg
      ? exitMinOut({ amountIn: amount, priceIn: pIn, priceOut: pOut, decimalsIn: item.decimals, decimalsOut: fundingCfg.decimals, slippageBps: slippage, feeBps })
      : null;

  // The pool's own quote and token order, read live: a sale the pool would refuse is said before signing.
  const pool = useQuery({
    queryKey: ["chain", "pool", route?.pool ?? ""],
    queryFn: () => chain.poolState(route!.pool),
    enabled: !!route && sell,
    staleTime: 30_000,
  });
  const orderOk = !pool.data || !route || (pool.data.tokens[route.inIdx] === item.asset && pool.data.tokens[route.outIdx] === funding);
  const quote = useQuery({
    queryKey: ["chain", "pool", route?.pool ?? "", "quote", route?.inIdx ?? 0, route?.outIdx ?? 0, amount.toString()],
    queryFn: () => chain.estimateSwap(route!.pool, route!.inIdx, route!.outIdx, amount),
    enabled: !!route && sell && amount > 0n && orderOk,
    staleTime: 15_000,
    refetchInterval: open && current !== "sell" ? 20_000 : false,
  });
  const quoteShort = sell && quote.data !== undefined && minOut !== null && quote.data < minOut;

  const started = current !== null;
  const busy = tx.busy;
  const doneAll = started && !busy && plan.current.every((s) => results[s]?.phase === "confirmed");
  const failedStep = plan.current.find((s) => results[s]?.phase === "failed");
  const sellBlocked = sell && (!route || !orderOk || needsTrust || minOut === null || minOut <= 0n || quoteShort);
  const canStart = !started && amount > 0n && !sellBlocked && !(sell && quote.isPending);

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
      const r = await tx.start({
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
        invalidate: [qk.vault(view.vault), qk.balance(item.asset, me), ["relay", "vaults", view.vault], pk.summary(view.vault)],
      });
      return r;
    }
    if (step === "sell") {
      const r = await tx.start({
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
          try {
            if (res.returnValue) setReceived(BigInt(scValToNative(res.returnValue) as bigint));
          } catch {
            // The pool's answer is a convenience; the wallet balance is the truth.
          }
        },
        invalidate: [qk.balance(item.asset, me), ...(funding ? [qk.balance(funding, me)] : []), testFundsKey(me, fundingCfg?.symbol ?? "")],
      });
      return r;
    }
    const c = pauseCall(view.vault);
    const r = await tx.start({
      action: "pause",
      label: "Pause copying",
      doneText: "Copying is paused.",
      send: (signer, source) => chain.invoke(source, signer, c.contract, c.method, c.args),
      invalidate: [qk.vault(view.vault)],
    });
    return r;
  }

  async function runFrom(steps: StepId[]) {
    for (const s of steps) {
      if (!(await runStep(s))) return;
    }
  }

  const start = () => {
    shownRef.current = minOut !== null ? { amount, min: minOut } : null;
    plan.current = ["withdraw", ...(sell ? (["sell"] as const) : []), ...(pause && !view.paused ? (["pause"] as const) : [])];
    setStopped(false);
    void runFrom(plan.current);
  };
  const retry = () => {
    if (!failedStep) return;
    setResults((r) => ({ ...r, [failedStep]: undefined }));
    tx.reset();
    void runFrom(plan.current.slice(plan.current.indexOf(failedStep)));
  };
  /** Stop after a failed sale: the asset stays in the wallet; still pause if asked. */
  const keepAsset = () => {
    plan.current = plan.current.filter((s) => s !== "sell");
    setStopped(true);
    setResults((r) => ({ ...r, sell: undefined }));
    tx.reset();
    if (plan.current.includes("pause") && results.pause?.phase !== "confirmed") void runFrom(["pause"]);
  };

  const steps: TxStep[] = (started ? plan.current : ["withdraw", ...(sell ? ["sell"] : []), ...(pause && !view.paused ? ["pause"] : [])]).map((s) => {
    const r = results[s as StepId] ?? (tx.run?.action === s ? tx.run : undefined);
    const title =
      s === "withdraw"
        ? `Withdraw ${amountText} from the vault to your wallet`
        : s === "sell"
          ? `Sell it for at least ${minOut === null ? "…" : formatToken(sentMin ?? shownRef.current?.min ?? minOut, "detail")} ${fundSym}`
          : "Pause copying";
    return { id: s, title, phase: r?.phase ?? "idle", hash: r?.hash, problem: r?.problem, note: s === "sell" ? "From your wallet, through the vault's own pool" : undefined };
  });

  const close = (o: boolean) => {
    if (!o && busy) return;
    onOpenChange(o);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg" data-testid="exit-dialog" data-asset={item.symbol}>
        <DialogHeader>
          <DialogTitle>Exit {item.symbol} now</DialogTitle>
          <DialogDescription>
            Your vault cannot sell for you, so the exit takes {(started ? plan.current.includes("sell") : sell) ? "two signatures" : "one signature"} from your wallet
            {(started ? plan.current.includes("pause") : pause && !view.paused) ? ", plus one to pause" : ""}.
          </DialogDescription>
        </DialogHeader>

        {!started && (
          <div className="flex flex-col gap-4">
            <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
              <li>
                Withdraw all of the vault&apos;s {item.symbol} (<span className="tabular-nums">{amountText}</span>) to your wallet.
              </li>
              <li className={cn(!sell && "text-muted-foreground line-through")}>
                Sell exactly that {item.symbol} for {fundSym} from your wallet, through the same pool the vault trades on.
              </li>
            </ol>

            {route ? (
              <Field orientation="horizontal">
                <Checkbox id={`${id}-sell`} checked={sell} onCheckedChange={(c) => setSell(c === true)} data-testid="exit-sell" />
                <FieldContent>
                  <FieldLabel htmlFor={`${id}-sell`}>Sell it for {fundSym}</FieldLabel>
                  <FieldDescription>Turn this off to keep the {item.symbol} in your wallet: step 2 is skipped.</FieldDescription>
                </FieldContent>
              </Field>
            ) : (
              <p className="text-sm text-muted-foreground">
                The vault&apos;s policy lists no pool that trades {item.symbol} for {fundSym}, so this app only withdraws it. You can sell it in your wallet afterwards.
              </p>
            )}

            {sell && route && (
              <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-medium" id={`${id}-slip`}>
                    Slippage on top of the pool&apos;s {formatBps(feeBps)} fee
                  </span>
                  <ToggleGroup aria-labelledby={`${id}-slip`} variant="outline" spacing={0} value={[String(slippage)]} onValueChange={(v) => v[0] && setSlippage(Number(v[0]))}>
                    {EXIT_SLIPPAGE_BPS.map((b) => (
                      <ToggleGroupItem key={b} value={String(b)} className="min-w-14" data-testid={`exit-slippage-${b}`}>
                        {formatBps(b)}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
                <p className="text-sm" data-testid="exit-min-out" data-min-out={minOut?.toString() ?? ""}>
                  You receive at least{" "}
                  <span className="font-semibold tabular-nums">{minOut === null ? (prices.isError ? "—" : "…") : `${formatToken(minOut, "detail")} ${fundSym}`}</span>
                  <span className="text-muted-foreground">
                    : the Reflector price, less {formatBps(feeBps + slippage)}. If the pool would pay less, nothing is sold and the {item.symbol} stays in your wallet.
                  </span>
                </p>
                {quote.data !== undefined && (
                  <p className="text-xs text-muted-foreground" data-testid="exit-quote">
                    The pool pays about <span className="tabular-nums">{formatToken(quote.data, "detail")}</span> {fundSym} right now.
                  </p>
                )}
                {prices.isError && <p className="text-sm text-danger">The Reflector price could not be read, so no minimum can be set. Try again in a minute.</p>}
                {!orderOk && <p className="text-sm text-danger">The pool&apos;s token order does not match the vault&apos;s policy, so this app will not sell through it.</p>}
                {quoteShort && (
                  <Alert variant="warning" role="none" data-testid="exit-quote-short">
                    <TriangleAlertIcon aria-hidden="true" />
                    <AlertTitle>The pool pays less than your minimum right now</AlertTitle>
                    <AlertDescription>The sale would fail. Allow more slippage, wait for the pool to move, or keep the {item.symbol} by turning off the sale.</AlertDescription>
                  </Alert>
                )}
                {needsTrust && (
                  <div className="flex flex-col gap-2">
                    <p className="text-sm">Your wallet cannot hold {fundSym} yet. Add it first, then start the exit:</p>
                    <TestFunds account={me} symbol={fundingCfg?.symbol} compact />
                  </div>
                )}
              </div>
            )}

            {!view.paused && (
              <Field orientation="horizontal">
                <Checkbox id={`${id}-pause`} checked={pause} onCheckedChange={(c) => setPause(c === true)} data-testid="exit-pause" />
                <FieldContent>
                  <FieldLabel htmlFor={`${id}-pause`}>Also pause copying</FieldLabel>
                  <FieldDescription>
                    Copying keeps running after the exit: the leader&apos;s next signal can buy {item.symbol} again with the {fundSym} left in the vault. Pausing stops that until you resume.
                  </FieldDescription>
                </FieldContent>
              </Field>
            )}
          </div>
        )}

        {started && <TxSteps steps={steps} data-testid="exit-steps" />}

        {doneAll && (
          <Alert variant="success" role="none" data-testid="exit-done" data-received={received?.toString() ?? ""} data-min-sent={sentMin?.toString() ?? ""} data-withdrawn={withdrawn?.toString() ?? ""}>
            <CircleCheckIcon aria-hidden="true" />
            <AlertTitle>{plan.current.includes("sell") ? `You sold your ${item.symbol}` : `The ${item.symbol} is in your wallet`}</AlertTitle>
            <AlertDescription>
              {plan.current.includes("sell")
                ? received !== null
                  ? `The pool paid ${formatToken(received, "detail")} ${fundSym} into your wallet (at least ${formatToken(sentMin ?? 0n, "detail")} was required).`
                  : `The ${fundSym} is in your wallet.`
                : stopped
                  ? `Nothing was sold: the ${item.symbol} stays in your wallet.`
                  : `You kept it: sell it in your wallet whenever you like.`}{" "}
              {plan.current.includes("pause") ? "Copying is paused." : view.paused ? "" : "Copying keeps running."}
            </AlertDescription>
          </Alert>
        )}

        {!started && (
          <p className="flex gap-2 text-xs text-muted-foreground">
            <InfoIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            Sigmax never holds your funds: both steps are signed by your wallet, and the sale goes straight from your wallet to the pool.
          </p>
        )}

        <DialogFooter>
          {!started ? (
            <>
              <Button variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button onClick={start} disabled={!canStart} data-testid="exit-start">
                {sell ? `Withdraw and sell ${item.symbol}` : `Withdraw ${item.symbol}`}
              </Button>
            </>
          ) : failedStep && !busy ? (
            <>
              {failedStep === "sell" && (
                <Button variant="outline" onClick={keepAsset} data-testid="exit-keep">
                  Keep the {item.symbol}
                </Button>
              )}
              <Button onClick={retry} data-testid="exit-retry">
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
