import { CircleAlertIcon, CircleCheckIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { Address } from "@/components/sigmax/Address";
import { Amount } from "@/components/sigmax/Amount";
import { TxLink } from "@/components/sigmax/TxLink";
import { TxSteps, type TxStep } from "@/components/sigmax/TxSteps";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { deployment } from "@/lib/deployment";
import { formatBps, plural, shortAddress } from "@/lib/format";
import { useTokenBalance } from "@/lib/queries";
import type { VaultResult } from "@/lib/relay";
import {
  countResults,
  MAX_REPOSTS,
  runOutcome,
  WARNING_OUTCOMES,
  type PublishRun,
  type PublishStep,
  type ResultCounts,
  type RunOutcome,
  vaultReason,
} from "@/lib/studio";
import type { TxPhase } from "@/lib/tx";
import { cn } from "@/lib/utils";

const ORDER: Exclude<PublishStep, "idle" | "settled" | "error">[] = ["sealing", "sending", "signing", "copying"];

type StepState = "done" | "current" | "todo" | "failed";

function stepStates(run: PublishRun): StepState[] {
  if (run.step === "settled") return ORDER.map(() => "done");
  if (run.step === "error") {
    const failedAt = Math.max(0, ORDER.indexOf(run.failedStep as (typeof ORDER)[number]));
    return ORDER.map((_, i) => (i < failedAt ? "done" : i === failedAt ? "failed" : "todo"));
  }
  const at = ORDER.indexOf(run.step as (typeof ORDER)[number]);
  return ORDER.map((_, i) => (i < at ? "done" : i === at ? "current" : "todo"));
}

const PHASE: Record<StepState, TxPhase> = { done: "confirmed", current: "preparing", todo: "idle", failed: "failed" };

/** The four steps of a publish, in the app's one progress list (`TxSteps`). */
function publishSteps(run: PublishRun, outcome: RunOutcome | null, counts: ResultCounts): TxStep[] {
  const [seal, send, sign, copy] = stepStates(run);
  const problem = run.step === "error" ? (run.error ?? undefined) : undefined;
  const signPhase: TxPhase = sign === "current" ? (run.signedTx ? "submitted" : "signing") : PHASE[sign!];
  return [
    {
      id: "seal",
      title: "Seal",
      kind: "step",
      phase: PHASE[seal!],
      status: seal === "current" ? "Encrypting the signal in this browser to the enclave's key…" : seal === "done" ? "Sealed in this browser" : undefined,
      problem: seal === "failed" ? problem : undefined,
    },
    {
      id: "send",
      title: "Upload the sealed signal",
      kind: "step",
      phase: PHASE[send!],
      status: send === "current" ? "Handing the sealed signal to the relay. It cannot read it." : send === "done" ? "With the relay, still sealed" : undefined,
      problem: send === "failed" ? problem : undefined,
    },
    {
      id: "sign",
      title: "Sign the commit",
      phase: signPhase,
      hash: run.commitTx ?? run.signedTx ?? undefined,
      status:
        signPhase === "signing"
          ? "Confirm in your wallet: the commit stores two hashes in the Signal Registry."
          : signPhase === "confirmed"
            ? "On the record in the Signal Registry"
            : undefined,
      problem: sign === "failed" ? problem : undefined,
    },
    {
      id: "copy",
      title: "Copy into vaults",
      kind: "step",
      phase: PHASE[copy!],
      status: copyStatus(run, outcome, counts),
      tone: outcome && WARNING_OUTCOMES.includes(outcome) ? "warning" : undefined,
      problem: copy === "failed" ? problem : undefined,
    },
  ];
}

/**
 * One publish, as it happens: the four steps in the app's progress list (a polite live region),
 * then each vault's outcome as the relay reports it. A signal that reached no vault is amber, with
 * each vault's reason and what it still holds. Everything stays on the page until the next publish.
 * Once settled, the form's "Publish another signal" is the one primary action; this panel offers
 * only the next close, as a secondary button.
 */
export function PublishProgress({
  run,
  onReset,
  onStartClose,
  notes,
  className,
}: {
  run: PublishRun;
  /** Where the signal's private details went (the leader's notebook, or this browser). */
  notes?: ReactNode;
  /** After an error: back to the form. */
  onReset: () => void;
  /** Prefill a full close of the run's asset (after a copied entry, or a close that left vaults holding). */
  onStartClose?: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const job = run.job;
  const results = job?.results ?? [];
  const counts = countResults(results);
  const outcome = runOutcome(run);
  const warn = !!outcome && WARNING_OUTCOMES.includes(outcome);
  const isClose = run.kind === "close";
  const noun = isClose ? "close" : "entry";
  const leftHolding = isClose && (outcome === "reached-none" || outcome === "some");

  // On phones the panel sits below the form: bring it into view once a publish starts.
  useEffect(() => {
    if (run.step !== "sealing" || !ref.current) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    ref.current.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [run.step]);

  const title =
    run.step === "error"
      ? `The ${noun} was not published`
      : outcome === "reached-none"
        ? `Your ${noun} reached no vault`
        : outcome === "relay-failed"
          ? `Your ${noun} is committed, not copied`
          : outcome === "lost"
            ? `Your ${noun} is committed`
            : outcome
              ? `Your ${noun} is published`
              : `Publishing your ${noun}`;

  return (
    <section
      ref={ref}
      aria-labelledby="publish-run-title"
      className={cn(cardClass, "flex scroll-mt-20 flex-col gap-5", warn && "border-warning/50", className)}
      data-testid="publish-run"
      data-state={run.step}
      data-job-status={job?.status ?? ""}
      data-outcome={outcome ?? ""}
    >
      <h2 id="publish-run-title" className="flex items-center gap-2 text-base font-semibold">
        {warn && <CircleAlertIcon className="size-4 shrink-0 text-warning" aria-hidden="true" />}
        {(outcome === "copied" || outcome === "some") && <CircleCheckIcon className="size-4 shrink-0 text-success" aria-hidden="true" />}
        {title}
      </h2>

      <TxSteps
        steps={publishSteps(run, outcome, counts)}
        failureTitle={run.commitTx ? "Your signal is committed, but copying did not start" : "Nothing was committed"}
      />

      {outcome === "reached-none" && (
        <Alert variant="warning" data-testid="reached-none">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>{isClose ? `No follower sold ${run.base}` : `No follower bought ${run.base}`}</AlertTitle>
          <AlertDescription>
            {isClose
              ? `Every vault that follows you skipped this close or failed it, so your followers are still in the position. Each row below gives the reason the relay recorded, and what that vault holds now.`
              : `Every vault that follows you skipped this entry or failed it. Each row below gives the reason the relay recorded.`}
          </AlertDescription>
        </Alert>
      )}

      {outcome === "some" && isClose && (
        <Alert variant="warning">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>{`${plural(counts.skipped + counts.failed, "vault")} did not sell`}</AlertTitle>
          <AlertDescription>Those followers are still in the position. Each row gives the reason the relay recorded, and what that vault holds now.</AlertDescription>
        </Alert>
      )}

      {job?.error && (
        <Alert variant={run.step === "settled" ? "warning" : "info"}>
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>The relay could not run this signal</AlertTitle>
          <AlertDescription className="break-words">
            {plainJobError(job.error)}{" "}
            {run.step === "settled"
              ? `Your signal is committed on-chain either way. This page posted it again ${plural(run.reposts, "time")} (at most ${MAX_REPOSTS}).`
              : "Trying again while this page still holds the sealed signal."}
          </AlertDescription>
        </Alert>
      )}

      {job?.status === "partial" && outcome !== "reached-none" && (
        <Alert variant="warning">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>Partly done</AlertTitle>
          <AlertDescription>
            Some vaults still failed after the relay's retries and {plural(run.reposts, "re-post")} from this page. Each row gives the recorded reason. Vaults that
            did trade are not affected; a new signal gives the others another chance.
          </AlertDescription>
        </Alert>
      )}

      {run.jobLost && (
        <Alert variant="warning">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>The relay lost track of this signal</AlertTitle>
          <AlertDescription>
            It may have restarted. Your signal is committed on-chain; copied trades, if any, still show in your record once the relay has read
            them.
          </AlertDescription>
        </Alert>
      )}

      {results.length > 0 && (
        <VaultResults results={results} holdingSymbol={isClose ? run.base : run.quote} isClose={isClose} closeNote={closeNote(run.closeBps)} />
      )}

      {notes}

      {(run.commitment || run.commitTx) && (
        <dl className="grid gap-1.5 border-t pt-4 text-sm" data-testid="run-ids">
          {run.commitment && (
            <div className="flex flex-wrap justify-between gap-x-3">
              <dt className="text-muted-foreground">Commitment</dt>
              <dd className="font-mono text-[0.9em]" translate="no" title={run.commitment}>
                {shortAddress(run.commitment, 6)}
              </dd>
            </div>
          )}
          {run.commitTx && (
            <div className="flex flex-wrap justify-between gap-x-3">
              <dt className="text-muted-foreground">Commit transaction</dt>
              <dd>
                <TxLink hash={run.commitTx} />
              </dd>
            </div>
          )}
        </dl>
      )}

      {run.step === "settled" && onStartClose && ((!isClose && counts.submitted > 0) || leftHolding) && (
        <div className="flex flex-wrap gap-2">
          {isClose ? (
            <Button variant="outline" onClick={onStartClose} data-testid="close-again">
              Close again: sell all {run.base}
            </Button>
          ) : (
            <Button variant="outline" onClick={onStartClose} data-testid="start-close">
              Close: sell back {run.base}
            </Button>
          )}
        </div>
      )}
      {run.step === "error" && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onReset} data-testid="publish-another">
            <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
            Back to the form
          </Button>
        </div>
      )}
    </section>
  );
}

/** The relay's job error in words; unknown errors keep their own text. */
function plainJobError(error: string): string {
  if (/fetch failed|ECONNREFUSED|enclave.*(unreachable|offline)/i.test(error)) return "The relay could not reach the enclave.";
  if (/401|unauthori[sz]ed/i.test(error)) return "The enclave refused the relay's credentials.";
  if (/ciphertext/i.test(error)) return `The sealed signal did not match its commitment (${error}).`;
  const t = error.trim();
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}`;
}

/** The copy step's line: progress while copying, the tally once settled. */
function copyStatus(run: PublishRun, outcome: RunOutcome | null, c: ResultCounts): string | undefined {
  if (run.step === "copying") {
    const handled = c.submitted + c.skipped + c.failed;
    if (!run.job || run.job.status === "waiting-for-commit") return "Waiting for the relay to see your commit on-chain…";
    if (run.reposts > 0 && run.job.status !== "executing") return `Posting the sealed signal again (try ${run.reposts} of ${MAX_REPOSTS})…`;
    return handled ? `Copying: ${plural(handled, "vault")} handled so far…` : "Copying into the vaults that follow you…";
  }
  if (run.step !== "settled") return undefined;
  const tally = () => {
    const parts = [`Copied into ${plural(c.submitted, "vault")}`];
    if (c.skipped) parts.push(`${c.skipped} skipped`);
    if (c.failed) parts.push(`${c.failed} failed`);
    return `${parts.join(", ")}.`;
  };
  switch (outcome) {
    case "lost":
      return "The relay no longer reports this signal.";
    case "relay-failed":
      return "No vault was copied: the relay could not run the signal.";
    case "no-followers":
      return "No vault follows you yet, so there was nothing to copy. Share your link to change that.";
    case "reached-none":
      return `Reached no vault: ${tally().replace(/^Copied into 0 vaults, /, "").replace(/\.$/, "")}.`;
    default:
      return tally();
  }
}

/** After a close's sold amount: the share of the vault's position the close asked for. */
function closeNote(bps: number | null): string | undefined {
  if (bps === null) return undefined;
  // A close is still capped by the pool's depth and the price band, so the share is an upper bound.
  return `${bps >= 10_000 ? "all it held" : `${formatBps(bps)} of what it held`}, up to the pool's depth`;
}

/** Each vault's outcome: a table on wide screens, compact stacked rows on phones (vault and badge on one line). */
function VaultResults({
  results,
  holdingSymbol,
  isClose,
  closeNote,
}: {
  results: VaultResult[];
  holdingSymbol: string;
  isClose: boolean;
  closeNote?: string;
}) {
  const sorted = [...results].sort((a, b) => order[a.status] - order[b.status]);
  // What a vault that did not trade holds now: read for the first few only (one chain read each).
  const holdingRows = new Set(sorted.filter((r) => r.status !== "submitted").slice(0, 10).map((r) => r.vault));
  return (
    <table className="w-full text-sm" data-testid="vault-results">
      <caption className="mb-2 text-left text-sm font-medium">Each vault that follows you</caption>
      <thead className="max-sm:sr-only">
        <tr className="border-b text-left text-xs text-muted-foreground">
          <th scope="col" className="py-2 pr-3 font-medium">
            Vault
          </th>
          <th scope="col" className="py-2 pr-3 font-medium">
            Outcome
          </th>
          <th scope="col" className="py-2 font-medium">
            Details
          </th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((r) => (
          <tr
            key={r.vault}
            className="border-b last:border-0 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-1 max-sm:py-2.5"
            data-testid="vault-result"
            data-status={r.status}
          >
            <td className="py-2.5 pr-3 align-top whitespace-nowrap max-sm:py-0">
              <Address value={r.vault} copy={false} />
            </td>
            <td className="py-2.5 pr-3 align-top max-sm:justify-self-end max-sm:py-0 max-sm:pr-0">
              <ResultBadge status={r.status} />
            </td>
            <td className="py-2.5 align-top text-muted-foreground max-sm:col-span-2 max-sm:py-0">
              <ResultDetail r={r} closeNote={closeNote} />
              {holdingRows.has(r.vault) && <Holding vault={r.vault} symbol={holdingSymbol} isClose={isClose} />}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const order: Record<VaultResult["status"], number> = { submitted: 0, skipped: 1, failed: 2 };
const resultWord: Record<VaultResult["status"], string> = { submitted: "Copied", skipped: "Skipped", failed: "Failed" };

const resultDot: Record<VaultResult["status"], string> = { submitted: "bg-success", skipped: "bg-warning", failed: "bg-danger" };

/** The outcome word in body text on a light chip, with a coloured dot: readable at AA on every tone. */
function ResultBadge({ status }: { status: VaultResult["status"] }) {
  return (
    <Badge variant="outline" className="gap-1.5 bg-background text-foreground">
      <span aria-hidden="true" className={cn("size-2 rounded-full", resultDot[status])} />
      {resultWord[status]}
    </Badge>
  );
}

function ResultDetail({ r, closeNote }: { r: VaultResult; closeNote?: string }) {
  // Without the leader's session the relay leaves out each vault's amounts and transaction.
  if (r.status === "submitted" && !r.amountIn && !r.tx) {
    return <span data-testid="result-redacted">Traded. Unlock your trades to see the amounts.</span>;
  }
  if (r.status === "submitted") {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {r.amountIn && r.tokenIn && (
          <span className="text-foreground">
            <Amount value={r.amountIn} token={r.tokenIn} />
            {r.amountOut && r.tokenOut && (
              <>
                {" "}
                <span className="text-muted-foreground">for</span> <Amount value={r.amountOut} token={r.tokenOut} />
              </>
            )}
            {closeNote && <span className="text-muted-foreground"> ({closeNote})</span>}
          </span>
        )}
        {r.tx && <TxLink hash={r.tx} />}
      </span>
    );
  }
  return (
    <span>
      {vaultReason(r.reason)}
      {r.status === "failed" && r.attempts > 1 && <span className="text-muted-foreground"> After {r.attempts} attempts.</span>}
    </span>
  );
}

/** What a vault that did not trade holds now, read from the chain. */
function Holding({ vault, symbol, isClose }: { vault: string; symbol: string; isClose: boolean }) {
  const token = deployment.assets[symbol]?.token ?? null;
  const balance = useTokenBalance(token ?? "", token ? vault : null);
  if (!token) return null;
  return (
    <span className="mt-1 block text-foreground" data-testid="vault-holding">
      {balance.isPending ? (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <Spinner className="size-3" aria-hidden="true" /> Reading what it holds…
        </span>
      ) : balance.isError ? (
        <span className="text-muted-foreground">What it holds could not be read just now.</span>
      ) : balance.data === 0n ? (
        isClose ? (
          `It holds no ${symbol}: nothing left to sell.`
        ) : (
          `It holds no ${symbol} to buy with.`
        )
      ) : (
        <>
          {isClose ? "Still holds " : "Holds "}
          <Amount value={balance.data} symbol={symbol} />
          {isClose ? "." : ", unchanged."}
        </>
      )}
    </span>
  );
}
