import { CircleAlertIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Address } from "@/components/sigmax/Address";
import { Amount } from "@/components/sigmax/Amount";
import { TxLink } from "@/components/sigmax/TxLink";
import { TxSteps, type TxStep } from "@/components/sigmax/TxSteps";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { plural, shortAddress } from "@/lib/format";
import type { VaultResult } from "@/lib/relay";
import { countResults, MAX_REPOSTS, plainReason, type PublishRun, type PublishStep, type ResultCounts } from "@/lib/studio";
import type { TxPhase } from "@/lib/tx";
import { cn } from "@/lib/utils";

const ORDER: Exclude<PublishStep, "idle" | "settled" | "error">[] = ["sealing", "sending", "signing", "copying"];

type StepState = "done" | "current" | "todo" | "failed";

function stepStates(run: PublishRun): StepState[] {
  // Committed either way; the last step failed when the relay could not run the signal at all.
  if (run.step === "settled") return ORDER.map((_, i) => (i === ORDER.length - 1 && run.job?.status === "failed" ? "failed" : "done"));
  if (run.step === "error") {
    const failedAt = Math.max(0, ORDER.indexOf(run.failedStep as (typeof ORDER)[number]));
    return ORDER.map((_, i) => (i < failedAt ? "done" : i === failedAt ? "failed" : "todo"));
  }
  const at = ORDER.indexOf(run.step as (typeof ORDER)[number]);
  return ORDER.map((_, i) => (i < at ? "done" : i === at ? "current" : "todo"));
}

const PHASE: Record<StepState, TxPhase> = { done: "confirmed", current: "preparing", todo: "idle", failed: "failed" };

/** The four steps of a publish, in the app's one progress list (`TxSteps`). */
function publishSteps(run: PublishRun): TxStep[] {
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
      title: "Send to the relay",
      kind: "step",
      phase: PHASE[send!],
      status: send === "current" ? "Handing over the sealed signal. The relay cannot read it." : send === "done" ? "With the relay, still sealed" : undefined,
      problem: send === "failed" ? problem : undefined,
    },
    {
      id: "sign",
      title: "Sign the commit",
      phase: signPhase,
      hash: run.commitTx ?? run.signedTx ?? undefined,
      status: signPhase === "signing" ? "Confirm in your wallet: the commit stores two hashes in the Signal Registry." : undefined,
      problem: sign === "failed" ? problem : undefined,
    },
    {
      id: "copy",
      title: "Copy into vaults",
      kind: "step",
      phase: PHASE[copy!],
      status: copy === "current" ? "Copying into the vaults that follow you…" : undefined,
      problem: copy === "failed" ? problem : undefined,
    },
  ];
}

/**
 * One publish, as it happens: the four steps in the app's progress list, a status line read out
 * politely, then each vault's outcome as the relay reports it. Everything stays on the page until
 * the next publish.
 */
export function PublishProgress({
  run,
  onReset,
  onCloseEntry,
  className,
}: {
  run: PublishRun;
  onReset: () => void;
  onCloseEntry?: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const job = run.job;
  const results = job?.results ?? [];
  const counts = countResults(results);
  const noun = run.kind === "close" ? "close" : "entry";

  // On phones the panel sits below the form: bring it into view once a publish starts.
  useEffect(() => {
    if (run.step !== "sealing" || !ref.current) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    ref.current.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [run.step]);

  const title =
    run.step === "error" ? `The ${noun} was not published` : run.step === "settled" ? (job?.status === "failed" ? `Your ${noun} is committed, not copied` : `Your ${noun} is published`) : `Publishing your ${noun}`;

  return (
    <section
      ref={ref}
      aria-labelledby="publish-run-title"
      className={cn(cardClass, "flex scroll-mt-20 flex-col gap-5", className)}
      data-testid="publish-run"
      data-state={run.step}
      data-job-status={job?.status ?? ""}
    >
      <h2 id="publish-run-title" className="text-base font-semibold">
        {title}
      </h2>

      <TxSteps
        steps={publishSteps(run)}
        failureTitle={run.commitTx ? "Your signal is committed, but copying did not start" : "Nothing was committed"}
      />

      <p role="status" aria-live="polite" className="text-sm" data-testid="publish-status">
        {statusLine(run, counts)}
      </p>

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

      {job?.status === "partial" && (
        <Alert variant="warning">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>Partly done</AlertTitle>
          <AlertDescription>
            Some vaults still failed after the relay's retries and {plural(run.reposts, "re-post")} from this page. Each row says why. Vaults that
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

      {results.length > 0 && <VaultResults results={results} />}

      {(run.commitment || run.commitTx) && (
        <dl className="grid gap-1.5 border-t pt-4 text-sm">
          {run.commitment && (
            <div className="flex flex-wrap justify-between gap-x-3">
              <dt className="text-muted-foreground">Commitment</dt>
              <dd className="font-mono text-xs" translate="no" title={run.commitment}>
                {shortAddress(run.commitment, 10)}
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

      {(run.step === "settled" || run.step === "error") && (
        <div className="flex flex-wrap gap-2">
          {run.step === "settled" && run.kind === "entry" && onCloseEntry && (
            <Button onClick={onCloseEntry} data-testid="close-this-entry">
              Close this entry
            </Button>
          )}
          <Button variant="outline" onClick={onReset} data-testid="publish-another">
            <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
            {run.step === "error" ? "Back to the form" : "Publish another"}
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

function statusLine(run: PublishRun, c: ResultCounts): string {
  switch (run.step) {
    case "idle":
      return "";
    case "sealing":
      return "Encrypting the signal in this browser to the enclave's key…";
    case "sending":
      return "Handing the sealed signal to the relay. It cannot read it.";
    case "signing":
      return "Approve the commit in your wallet. It stores two hashes in the Signal Registry.";
    case "error":
      return run.commitTx ? "Your signal is committed, but copying stopped." : "Publishing stopped before anything was committed.";
    case "copying": {
      const handled = c.submitted + c.skipped + c.failed;
      if (!run.job || run.job.status === "waiting-for-commit") return "Committed. Waiting for the relay to see your commit on-chain…";
      if (run.reposts > 0 && run.job.status !== "executing") return `Posting the sealed signal again (try ${run.reposts} of ${MAX_REPOSTS})…`;
      return handled ? `Copying: ${plural(handled, "vault")} handled so far…` : "Copying into the vaults that follow you…";
    }
    case "settled": {
      const job = run.job;
      if (!job) return "Published. The relay no longer reports this signal.";
      const total = c.submitted + c.skipped + c.failed;
      if (job.status === "failed" && total === 0) return "Committed on-chain, but no vault was copied: the relay could not run the signal.";
      if (total === 0) return "Committed. No vault follows you yet, so there was nothing to copy. Share your link to change that.";
      const parts = [`Copied into ${plural(c.submitted, "vault")}`];
      if (c.skipped) parts.push(`${c.skipped} skipped`);
      if (c.failed) parts.push(`${c.failed} failed`);
      return `${parts.join(", ")}.`;
    }
  }
}

/** Each vault's outcome: a table on wide screens, stacked rows on phones. */
function VaultResults({ results }: { results: VaultResult[] }) {
  const sorted = [...results].sort((a, b) => order[a.status] - order[b.status]);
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
          <tr key={r.vault} className="border-b last:border-0 max-sm:flex max-sm:flex-col max-sm:gap-1.5 max-sm:py-3" data-testid="vault-result" data-status={r.status}>
            <td className="py-2.5 pr-3 align-top whitespace-nowrap">
              <Address value={r.vault} copy={false} />
            </td>
            <td className="py-2.5 pr-3 align-top max-sm:py-0">
              <ResultBadge status={r.status} />
            </td>
            <td className="py-2.5 align-top text-muted-foreground max-sm:py-0">
              <ResultDetail r={r} />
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

function ResultDetail({ r }: { r: VaultResult }) {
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
          </span>
        )}
        {r.tx && <TxLink hash={r.tx} />}
      </span>
    );
  }
  return (
    <span>
      {plainReason(r.reason)}
      {r.status === "failed" && r.attempts > 1 && <span className="text-muted-foreground"> After {r.attempts} attempts.</span>}
    </span>
  );
}

