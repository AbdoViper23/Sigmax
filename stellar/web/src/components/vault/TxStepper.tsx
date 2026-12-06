import type { Signer, SubmitResult } from "@sigmax/stellar-client";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, CircleIcon, XIcon } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { TxLink } from "@/components/sigmax/TxLink";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { vaultTxProblem, type TxProblem, type VaultAction } from "@/lib/portfolio";
import { cn } from "@/lib/utils";
import { useWallet } from "@/lib/wallet/context";

/**
 * Where one transaction stands. `chain.invoke` resolves only once the network confirms, so the
 * stages come from wrapping the wallet's signer: entering it means the wallet is asking, and
 * returning from it means the envelope is signed and sent, with its hash known.
 */
export type TxPhase = "preparing" | "signing" | "submitted" | "confirmed" | "failed";

export interface TxRun {
  action: VaultAction;
  /** What is being done, for example "Deposit 5 USDC". */
  label: string;
  phase: TxPhase;
  hash?: string;
  /** Said once confirmed, for example "Deposited 5 USDC." */
  doneText: string;
  problem?: TxProblem;
}

const hashOf = (signedXdr: string, passphrase: string): string | undefined => {
  try {
    return Buffer.from(TransactionBuilder.fromXDR(signedXdr, passphrase).hash()).toString("hex");
  } catch {
    return undefined;
  }
};

export interface TxRequest {
  action: VaultAction;
  label: string;
  doneText: string;
  /** Builds and submits the transaction with the tracked signer, signed for `source`. */
  send: (signer: Signer, source: string) => Promise<SubmitResult>;
  /** Query prefixes to refetch after it confirms. */
  invalidate: QueryKey[];
  onConfirmed?: (r: SubmitResult) => void;
}

/**
 * One transaction at a time for a page: run a write, follow its stages, and refetch what it
 * changed. `busy` is true from the first click until the network answers, so every write button
 * can be disabled and a double submit is impossible.
 */
export function useVaultTx() {
  const wallet = useWallet();
  const queryClient = useQueryClient();
  const [run, setRun] = useState<TxRun | null>(null);
  const live = useRef(0);

  const busy = !!run && (run.phase === "preparing" || run.phase === "signing" || run.phase === "submitted");

  const start = useCallback(
    async (req: TxRequest) => {
      const source = wallet.address;
      if (!source || busy) return;
      const id = ++live.current;
      const update = (patch: Partial<TxRun>) => id === live.current && setRun((r) => (r ? { ...r, ...patch } : r));
      setRun({ action: req.action, label: req.label, doneText: req.doneText, phase: "preparing" });
      const tracked: Signer = async (xdr, passphrase) => {
        update({ phase: "signing" });
        const signed = await wallet.signer(xdr, passphrase);
        update({ phase: "submitted", hash: hashOf(signed, passphrase) });
        return signed;
      };
      try {
        const r = await req.send(tracked, source);
        update({ phase: "confirmed", hash: r.hash });
        req.onConfirmed?.(r);
        await Promise.all(req.invalidate.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      } catch (e) {
        update({ phase: "failed", problem: vaultTxProblem(e, req.action) });
      }
    },
    [wallet.address, wallet.signer, busy, queryClient],
  );

  const dismiss = useCallback(() => {
    if (!busy) setRun(null);
  }, [busy]);

  return { run, busy, start, dismiss };
}

export type VaultTx = ReturnType<typeof useVaultTx>;

const STEPS: { phase: Exclude<TxPhase, "failed">; label: (wallet: string) => string }[] = [
  { phase: "preparing", label: () => "Check the transaction" },
  { phase: "signing", label: (w) => `Sign in ${w}` },
  { phase: "submitted", label: () => "Send to the network" },
  { phase: "confirmed", label: () => "Confirmed" },
];
const ORDER: TxPhase[] = ["preparing", "signing", "submitted", "confirmed"];

/**
 * The stages of the page's current transaction, shown in the section that started it. The region
 * is always rendered (`role="status"`), so screen readers hear each stage; a failure is an alert
 * with the plain message first and the raw cause under "Details".
 *
 * `data-action`, `data-state` and `data-hash` describe the run this region shows (empty when it
 * shows none), so tests can wait on one exact outcome.
 */
export function TxStepper({ tx, actions, className }: { tx: VaultTx; actions: VaultAction[]; className?: string }) {
  const wallet = useWallet();
  const run = tx.run && actions.includes(tx.run.action) ? tx.run : null;
  const walletName = wallet.kind === "test" ? "the test wallet" : "Varial";
  const reached = run ? (run.phase === "failed" ? -1 : ORDER.indexOf(run.phase)) : -1;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="tx-status"
      data-action={run?.action ?? ""}
      data-state={run?.phase ?? ""}
      data-hash={run?.hash ?? ""}
      className={cn(!run && "hidden", className)}
    >
      {run && run.phase !== "failed" && (
        <div className={cn("rounded-lg border p-3 text-sm", run.phase === "confirmed" ? "border-success/40 bg-card" : "bg-card")}>
          <div className="flex items-start justify-between gap-2">
            <p className="font-medium">{run.phase === "confirmed" ? run.doneText : `${run.label}…`}</p>
            {run.phase === "confirmed" && (
              <Button variant="ghost" size="icon-xs" onClick={tx.dismiss} aria-label="Dismiss" className="-mt-0.5 -mr-1 text-muted-foreground">
                <XIcon />
              </Button>
            )}
          </div>
          <ol className="mt-2 flex flex-col gap-1.5">
            {STEPS.map((s, i) => {
              const done = i < reached || run.phase === "confirmed";
              const current = i === reached && run.phase !== "confirmed";
              return (
                <li key={s.phase} className={cn("flex items-center gap-2", !done && !current && "text-muted-foreground")}>
                  {done ? (
                    <CheckIcon aria-hidden="true" className="size-4 text-success" />
                  ) : current ? (
                    <Spinner aria-hidden="true" className="size-4 text-primary" />
                  ) : (
                    <CircleIcon aria-hidden="true" className="size-4 opacity-40" />
                  )}
                  <span>
                    {s.label(walletName)}
                    {current && <span className="sr-only"> (in progress)</span>}
                    {done && <span className="sr-only"> (done)</span>}
                  </span>
                  {s.phase === "submitted" && run.hash && (done || current) && (
                    <span className="ml-auto min-w-0 truncate">
                      <TxLink hash={run.hash} chars={5} />
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {run && run.phase === "failed" && run.problem && <TxFailure problem={run.problem} label={run.label} hash={run.hash} onDismiss={tx.dismiss} />}
    </div>
  );
}

function TxFailure({ problem, label, hash, onDismiss }: { problem: TxProblem; label: string; hash?: string; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Alert variant="destructive" role="none">
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>{label} did not go through</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p className="text-foreground/80">{problem.message}</p>
        {hash && (
          <p>
            Transaction: <TxLink hash={hash} chars={5} />
          </p>
        )}
        <Collapsible open={open} onOpenChange={setOpen}>
          <div className="flex flex-wrap items-center gap-2">
            <CollapsibleTrigger render={<Button variant="ghost" size="xs" className="-ml-2 text-muted-foreground" />}>
              Details
              <ChevronDownIcon aria-hidden="true" className={cn("transition-transform", open && "rotate-180")} />
            </CollapsibleTrigger>
            <Button variant="outline" size="xs" onClick={onDismiss}>
              Dismiss
            </Button>
          </div>
          <CollapsibleContent>
            <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
              {problem.detail}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      </AlertDescription>
    </Alert>
  );
}
