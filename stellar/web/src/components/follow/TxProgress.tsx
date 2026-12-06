import { CheckIcon, CircleAlertIcon, CircleIcon } from "lucide-react";

import { TxLink } from "@/components/sigmax/TxLink";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import type { TxProblem, TxStage } from "@/lib/follow";
import { cn } from "@/lib/utils";

/** One action in the signing list: its stage, its hash as soon as it exists, and a plain error. */
export interface TxItem {
  id: string;
  /** What it does, e.g. "Create your vault". */
  title: string;
  /** One line under the title while it waits. */
  note?: string;
  stage: TxStage;
  hash?: string;
  problem?: TxProblem;
  /** For a step that is a check, not a transaction (no wallet, no hash). */
  check?: boolean;
}

const STAGE_TEXT: Record<TxStage, string> = {
  idle: "Not started",
  preparing: "Preparing…",
  signing: "Waiting for your signature in your wallet…",
  confirming: "Sent. Waiting for the network to confirm…",
  done: "Confirmed",
  failed: "Stopped",
};

const CHECK_TEXT: Partial<Record<TxStage, string>> = {
  preparing: "Checking…",
  signing: "Checking…",
  confirming: "Checking…",
  done: "Passed",
};

/**
 * The transactions of a flow as an ordered list, each with its live stage. The list is a polite
 * live region, so a screen reader hears each change; a failure also shows as an alert with the
 * raw cause one click away.
 */
export function TxProgress({ items }: { items: TxItem[] }) {
  return (
    <div role="status" aria-live="polite">
      <ol className="flex flex-col divide-y rounded-xl border bg-card" aria-label="Progress" data-testid="tx-progress">
        {items.map((t) => {
          const busy = t.stage === "preparing" || t.stage === "signing" || t.stage === "confirming";
          return (
            <li key={t.id} className="flex gap-3 p-4" data-testid={`tx-${t.id}`} data-stage={t.stage}>
              <span
                className={cn(
                  "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border",
                  t.stage === "done" && "border-success bg-success text-primary-foreground",
                  t.stage === "failed" && "border-danger text-danger",
                  busy && "border-foreground/40",
                  t.stage === "idle" && "text-muted-foreground",
                )}
                aria-hidden="true"
              >
                {t.stage === "done" ? (
                  <CheckIcon className="size-3.5" />
                ) : t.stage === "failed" ? (
                  <CircleAlertIcon className="size-3.5" />
                ) : busy ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <CircleIcon className="size-2 fill-current" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{t.title}</div>
                <div className={cn("text-sm", t.stage === "failed" ? "text-danger" : "text-muted-foreground")}>
                  {t.stage === "idle" && t.note ? t.note : (t.check ? CHECK_TEXT[t.stage] : undefined) ?? STAGE_TEXT[t.stage]}
                </div>
                {t.hash && (
                  <div className="mt-1 text-sm text-muted-foreground">
                    Transaction <TxLink hash={t.hash} />
                  </div>
                )}
                {t.problem && (
                  <div role="alert" className="mt-2 text-sm">
                    <p className="text-foreground">{t.problem.message}</p>
                    <Collapsible className="mt-1">
                      <CollapsibleTrigger className="rounded-sm text-xs text-muted-foreground underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                        Details
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap">{t.problem.detail}</pre>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
