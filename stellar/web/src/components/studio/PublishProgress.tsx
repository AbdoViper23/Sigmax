import { CheckIcon, CircleAlertIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Address } from "@/components/sigmax/Address";
import { Amount } from "@/components/sigmax/Amount";
import { TxLink } from "@/components/sigmax/TxLink";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { plural, shortAddress } from "@/lib/format";
import type { VaultResult } from "@/lib/relay";
import { countResults, MAX_REPOSTS, plainReason, type PublishRun, type PublishStep } from "@/lib/studio";
import { cn } from "@/lib/utils";

const STEPS: { step: Exclude<PublishStep, "idle" | "settled" | "error">; label: string }[] = [
  { step: "sealing", label: "Sealing" },
  { step: "sending", label: "Sending" },
  { step: "signing", label: "Sign in wallet" },
  { step: "copying", label: "Copying" },
];

type StepState = "done" | "current" | "todo" | "failed";

function stepStates(run: PublishRun): StepState[] {
  const order = STEPS.map((s) => s.step);
  // Committed either way; the last step failed when the relay could not run the signal at all.
  if (run.step === "settled") return order.map((_, i) => (i === order.length - 1 && run.job?.status === "failed" ? "failed" : "done"));
  if (run.step === "error") {
    const failedAt = Math.max(0, order.indexOf(run.failedStep as (typeof order)[number]));
    return order.map((_, i) => (i < failedAt ? "done" : i === failedAt ? "failed" : "todo"));
  }
  const at = order.indexOf(run.step as (typeof order)[number]);
  return order.map((_, i) => (i < at ? "done" : i === at ? "current" : "todo"));
}

/**
 * One publish, as it happens: a four-step indicator, a status line read out politely, then each
 * vault's outcome as the relay reports it. Everything stays on the page until the next publish.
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
  const states = stepStates(run);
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
      className={cn("flex scroll-mt-20 flex-col gap-5 rounded-xl border bg-card p-5", className)}
      data-testid="publish-run"
      data-state={run.step}
      data-job-status={job?.status ?? ""}
    >
      <h2 id="publish-run-title" className="text-lg font-semibold tracking-tight">
        {title}
      </h2>

      <ol className="grid grid-cols-4 gap-2" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s.step} className="flex min-w-0 flex-col items-center gap-1.5 text-center" aria-current={states[i] === "current" ? "step" : undefined}>
            <StepMark state={states[i]!} index={i} />
            <span className={cn("text-xs leading-tight", states[i] === "todo" ? "text-muted-foreground" : "font-medium text-foreground")}>
              {s.label}
              <span className="sr-only">: {stepWord[states[i]!]}</span>
            </span>
          </li>
        ))}
      </ol>

      <p role="status" aria-live="polite" className="text-sm" data-testid="publish-status">
        {statusLine(run, counts)}
      </p>

      {run.step === "error" && run.error && (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>{run.commitTx ? "Your signal is committed, but copying did not start" : "Nothing was committed"}</AlertTitle>
          <AlertDescription className="break-words">{run.error}</AlertDescription>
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

const stepWord: Record<StepState, string> = { done: "done", current: "in progress", todo: "not started", failed: "stopped" };

function StepMark({ state, index }: { state: StepState; index: number }) {
  const base = "flex size-8 items-center justify-center rounded-full border text-xs font-medium tabular-nums";
  if (state === "done")
    return (
      <span className={cn(base, "border-primary bg-primary text-primary-foreground")} aria-hidden="true">
        <CheckIcon className="size-4" />
      </span>
    );
  if (state === "current")
    return (
      <span className={cn(base, "border-primary bg-accent text-accent-foreground")} aria-hidden="true">
        <Spinner className="size-4" />
      </span>
    );
  if (state === "failed")
    return (
      <span className={cn(base, "border-danger bg-danger/10 text-danger")} aria-hidden="true">
        <XIcon className="size-4" />
      </span>
    );
  return (
    <span className={cn(base, "bg-background text-muted-foreground")} aria-hidden="true">
      {index + 1}
    </span>
  );
}

function statusLine(run: PublishRun, c: { submitted: number; skipped: number; failed: number }): string {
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

