import { CheckIcon, ChevronDownIcon, CircleAlertIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { isBusyPhase, type TxAction, type TxController, type TxPhase, type TxProblem } from "@/lib/tx";
import { cn } from "@/lib/utils";

import { TxLink } from "./TxLink";

/** One step of a flow: a transaction, a check (no wallet, no hash), or any other step. */
export interface TxStep {
  id: string;
  /** What it does, e.g. "Create your vault". */
  title: string;
  /** One line under the title while it waits. */
  note?: string;
  phase: TxPhase;
  /** Shown as a link as soon as the wallet has signed. */
  hash?: string;
  problem?: TxProblem;
  /** "tx" (default): the wallet signs it. "check": verified in this browser. "step": anything else. */
  kind?: "tx" | "check" | "step";
  /** Overrides the status line for the current phase (for example the studio's copy progress). */
  status?: string;
  /** "warning": the step finished, but not as hoped (an amber mark), e.g. a signal no vault copied. */
  tone?: "warning";
  /** Shown under the status line (list layout); decorative content must hide itself from assistive technology. */
  detail?: ReactNode;
}

/** The one status line per phase. The wallet is named one way everywhere: "your wallet". */
export const PHASE_TEXT: Record<TxPhase, string> = {
  idle: "Not started",
  preparing: "Preparing…",
  signing: "Confirm in your wallet…",
  submitted: "Sent. Waiting for the network…",
  confirmed: "Confirmed",
  failed: "Stopped",
};

const CHECK_TEXT: Record<TxPhase, string> = {
  idle: "Not started",
  preparing: "Checking…",
  signing: "Checking…",
  submitted: "Checking…",
  confirmed: "Passed",
  failed: "Did not pass",
};

const STEP_TEXT: Record<TxPhase, string> = {
  idle: "Not started",
  preparing: "In progress…",
  signing: "In progress…",
  submitted: "In progress…",
  confirmed: "Done",
  failed: "Stopped",
};

export function stepStatus(s: TxStep): string {
  if (s.status) return s.status;
  if (s.phase === "idle" && s.note) return s.note;
  return (s.kind === "check" ? CHECK_TEXT : s.kind === "step" ? STEP_TEXT : PHASE_TEXT)[s.phase];
}

export type MarkState = "done" | "current" | "failed" | "todo" | "warning";

export const markState = (p: TxPhase): MarkState => (p === "confirmed" ? "done" : p === "failed" ? "failed" : isBusyPhase(p) ? "current" : "todo");

const MARK_WORD: Record<MarkState, string> = { done: "done", current: "in progress", todo: "not started", failed: "stopped", warning: "needs attention" };

/** The one check, spinner, alert and dot of every progress list in the app. */
export function StepMark({ state, className }: { state: MarkState; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border",
        state === "done" && "border-success bg-success text-primary-foreground",
        state === "failed" && "border-danger bg-danger/10 text-danger",
        state === "warning" && "border-warning bg-warning/10 text-warning",
        state === "current" && "border-primary text-primary",
        state === "todo" && "text-muted-foreground",
        className,
      )}
    >
      {state === "done" ? (
        <CheckIcon className="size-3.5" />
      ) : state === "failed" ? (
        <XIcon className="size-3.5" />
      ) : state === "warning" ? (
        <CircleAlertIcon className="size-3.5" />
      ) : state === "current" ? (
        <Spinner className="size-3.5" role="presentation" aria-hidden="true" />
      ) : (
        <span className="size-1.5 rounded-full bg-current" />
      )}
    </span>
  );
}

/**
 * A flow's steps with their live stage. `list`: each step on its own row with its status line
 * and transaction link (follow, studio). `compact`: one transaction's stages as a short checklist
 * under a heading line (vault cards).
 *
 * The steps are a polite live region (`role="status"`); a failure is rendered beside it as an
 * alert, so it is announced at once and never twice. Test ids and data attributes go on the
 * wrapper, which holds both.
 */
export function TxSteps({
  steps,
  layout = "list",
  heading,
  onDismiss,
  failureTitle,
  className,
  ...data
}: {
  steps: TxStep[];
  layout?: "list" | "compact";
  /** Compact only: the line above the checklist, e.g. "Deposit 5 USDC…" or "Deposited 5 USDC.". */
  heading?: ReactNode;
  /** Shows Dismiss on a confirmed compact run and on a failure. */
  onDismiss?: () => void;
  /** The failure alert's title; defaults to "<step title> did not go through". */
  failureTitle?: string;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  const failed = steps.find((s) => s.phase === "failed" && s.problem);
  return (
    <div className={cn("flex flex-col gap-3", className)} {...data}>
      <div role="status" aria-live="polite">
        {layout === "list" ? <ListLayout steps={steps} /> : <CompactLayout step={steps[0]} heading={heading} onDismiss={onDismiss} />}
      </div>
      {failed && <TxFailure title={failureTitle ?? `${failed.title} did not go through`} problem={failed.problem!} hash={failed.hash} onDismiss={onDismiss} />}
    </div>
  );
}

function ListLayout({ steps }: { steps: TxStep[] }) {
  return (
    <ol className="flex flex-col divide-y rounded-xl border bg-card" aria-label="Progress">
      {steps.map((s) => {
        const state: MarkState = s.tone === "warning" ? "warning" : markState(s.phase);
        return (
          <li key={s.id} className="flex gap-3 p-4" data-testid={`tx-${s.id}`} data-stage={s.phase} aria-current={state === "current" ? "step" : undefined}>
            <StepMark state={state} className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className={cn("font-medium", state === "todo" && "text-muted-foreground")}>
                {s.title}
                <span className="sr-only">: {MARK_WORD[state]}</span>
              </div>
              <div className={cn("text-sm", s.phase === "failed" ? "text-danger" : "text-muted-foreground")}>{stepStatus(s)}</div>
              {s.hash && (
                <div className="mt-1 text-sm text-muted-foreground">
                  Transaction <TxLink hash={s.hash} />
                </div>
              )}
              {s.detail}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const COMPACT: { phase: Exclude<TxPhase, "idle" | "failed">; label: string }[] = [
  { phase: "preparing", label: "Check the transaction" },
  { phase: "signing", label: "Confirm in your wallet" },
  { phase: "submitted", label: "Send to the network" },
  { phase: "confirmed", label: "Confirmed" },
];
const ORDER: TxPhase[] = COMPACT.map((c) => c.phase);

function CompactLayout({ step, heading, onDismiss }: { step: TxStep | undefined; heading?: ReactNode; onDismiss?: () => void }) {
  if (!step || step.phase === "idle" || step.phase === "failed") return null;
  const confirmed = step.phase === "confirmed";
  const reached = ORDER.indexOf(step.phase);
  return (
    <div className={cn("rounded-lg border bg-card p-3 text-sm", confirmed && "border-success/40")}>
      <div className="flex items-start justify-between gap-2">
        <p className="font-medium">{heading ?? step.title}</p>
        {confirmed && onDismiss && (
          <Button variant="ghost" size="icon-xs" onClick={onDismiss} aria-label="Dismiss" className="-mt-0.5 -mr-1 text-muted-foreground">
            <XIcon />
          </Button>
        )}
      </div>
      <ol className="mt-2 flex flex-col gap-1.5">
        {COMPACT.map((c, i) => {
          const state: MarkState = confirmed || i < reached ? "done" : i === reached ? "current" : "todo";
          return (
            <li key={c.phase} className={cn("flex min-w-0 items-center gap-2", state === "todo" && "text-muted-foreground")}>
              <StepMark state={state} className="size-5" />
              <span>
                {c.label}
                <span className="sr-only"> ({MARK_WORD[state]})</span>
              </span>
              {c.phase === "submitted" && step.hash && state !== "todo" && (
                <span className="ml-auto min-w-0 truncate">
                  <TxLink hash={step.hash} />
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A failed step: the plain message first, the transaction link, and the raw cause one click away. */
export function TxFailure({ title, problem, hash, onDismiss }: { title: string; problem: TxProblem; hash?: string; onDismiss?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Alert variant="destructive" data-testid="tx-failure">
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p className="text-foreground/80">{problem.message}</p>
        {hash && (
          <p>
            Transaction: <TxLink hash={hash} />
          </p>
        )}
        <Collapsible open={open} onOpenChange={setOpen}>
          <div className="flex flex-wrap items-center gap-2">
            <CollapsibleTrigger render={<Button variant="ghost" size="xs" className="-ml-2 text-muted-foreground" />}>
              Details
              <ChevronDownIcon data-icon="inline-end" aria-hidden="true" className={cn("transition-transform", open && "rotate-180")} />
            </CollapsibleTrigger>
            {onDismiss && (
              <Button variant="outline" size="xs" onClick={onDismiss}>
                Dismiss
              </Button>
            )}
          </div>
          <CollapsibleContent>
            <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">{problem.detail}</pre>
          </CollapsibleContent>
        </Collapsible>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The page's current `useTx` run, in the section that started it (`actions` names which runs this
 * section shows). Always rendered, hidden when idle, so `data-action`, `data-state` and
 * `data-hash` describe exactly one outcome for tests to wait on.
 */
export function TxStatus({ tx, actions, className }: { tx: TxController; actions: TxAction[]; className?: string }) {
  const run = tx.run && actions.includes(tx.run.action) ? tx.run : null;
  return (
    <TxSteps
      layout="compact"
      steps={run ? [{ id: run.action, title: run.label, phase: run.phase, hash: run.hash, problem: run.problem }] : []}
      heading={run ? (run.phase === "confirmed" ? run.doneText : `${run.label}…`) : undefined}
      onDismiss={tx.dismiss}
      className={cn(!run && "hidden", className)}
      data-testid="tx-status"
      data-action={run?.action ?? ""}
      data-state={run?.phase ?? ""}
      data-hash={run?.hash ?? ""}
    />
  );
}
