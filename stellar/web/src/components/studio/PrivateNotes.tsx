import { KeyRoundIcon, LockKeyholeIcon, NotebookPenIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatBps, plural } from "@/lib/format";
import type { NotebookSnapshot, SignalNote } from "@/lib/notebook";
import type { PrivateViewState } from "@/lib/studio";
import { cn } from "@/lib/utils";

/**
 * One signal's private details in a line, for the leader's eyes only (the studio never renders it
 * elsewhere): "Buy XLM with 10% of USDC · Take profit 0.45 · Stop loss 0.3", or "Sell 100% of XLM
 * for USDC". Marked with a lock and "only you" for screen readers.
 */
export function NoteLine({ note, className }: { note: SignalNote; className?: string }) {
  return (
    <p className={cn("flex items-start gap-1.5 text-sm text-foreground", className)} data-testid="signal-note" data-kind={note.kind}>
      <LockKeyholeIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span>
        <span className="sr-only">Your private details, only you see them: </span>
        {noteText(note)}
      </span>
    </p>
  );
}

/** The words of `NoteLine`. */
export function noteText(note: SignalNote): string {
  const size = formatBps(note.sizeBps);
  if (note.kind === "close") return `Sell ${size} of ${note.base} for ${note.quote}`;
  const parts = [`Buy ${note.base} with ${size} of ${note.quote}`];
  if (note.takeProfit) parts.push(`Take profit ${note.takeProfit}`);
  if (note.stopLoss) parts.push(`Stop loss ${note.stopLoss}`);
  return parts.join(" · ");
}

type Notebook = NotebookSnapshot & { unlock: () => Promise<boolean> };

/**
 * Where the leader's signal details stand: sealed in the notebook and locked, open, or kept in this
 * browser only and why. A status: the one unlock is "Unlock my private view" in Open trades
 * (`view` "locked"); once the trades are unlocked, a notebook still locked (after a reload, or a
 * declined key signature) gets its own button here.
 */
export function NotebookBar({ notebook, view = "trades", className }: { notebook: Notebook; view?: PrivateViewState; className?: string }) {
  const { status, notes, localOnly, localReason, error, saving } = notebook;
  const busy = status === "unlocking" || saving;
  let body: ReactNode;
  let action: ReactNode = null;
  if (status === "open") {
    body = (
      <>
        <span className="font-medium">Your notebook is open.</span>{" "}
        <span className="text-muted-foreground">
          {notes.size ? `${plural(notes.size, "signal")} with full details, shown beside each signal and trade.` : "Details of the signals you send are kept here."} Only you
          can read them.
        </span>
      </>
    );
  } else {
    body = (
      <>
        <span className="font-medium">Your signal details are private.</span>{" "}
        <span className="text-muted-foreground">
          They are encrypted in this browser with a key only your wallet can make, and kept at the relay unreadable.{" "}
          {view === "locked" ? (
            <>
              <a href="#open-trades-title" className="font-medium text-foreground underline underline-offset-4">
                Unlock your private view
              </a>{" "}
              under Open trades to show them.
            </>
          ) : (
            "Showing them takes one signature: it moves no funds."
          )}
        </span>
      </>
    );
    if (view !== "locked") action = (
      <Button variant="outline" size="sm" onClick={() => void notebook.unlock()} disabled={busy} data-testid="notebook-unlock">
        {busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <KeyRoundIcon data-icon="inline-start" aria-hidden="true" />}
        {busy ? "Confirm in your wallet…" : "Show my signal details"}
      </Button>
    );
  }
  return (
    <div className={cn("flex flex-col gap-2 rounded-xl border bg-card p-4 text-sm", className)} data-testid="notebook-bar" data-state={status}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <NotebookPenIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-64">{body}</p>
        {action}
      </div>
      {localOnly > 0 && <LocalOnlyLine count={localOnly} reason={localReason} />}
      {error && localReason !== "declined" && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function LocalOnlyLine({ count, reason }: { count: number; reason: NotebookSnapshot["localReason"] }) {
  const why =
    reason === "declined"
      ? "you declined the notebook signature"
      : reason === "not-indexed"
        ? "the relay keeps a notebook once your first signal is indexed; they move there then"
        : reason === "relay"
          ? "the notebook could not be reached; they move there on the next try"
          : reason === "failed"
            ? "your notebook could not be opened"
            : "they move to your notebook once you open it";
  return (
    <p className="text-muted-foreground" data-testid="notes-local" data-reason={reason ?? ""}>
      {plural(count, "signal")} with details kept in this browser only: {why}.
    </p>
  );
}

/** Under a publish run: where this signal's details went. */
export function NoteSaveStatus({ commitment, notebook }: { commitment: string; notebook: Notebook }) {
  const local = notebook.localCommitments.has(commitment);
  const known = notebook.notes.has(commitment);
  if (!known) return null;
  let text: ReactNode;
  let action: ReactNode = null;
  if (!local) text = "Its details are saved in your private notebook. Only you can read them.";
  else if (notebook.status === "unlocking" || notebook.saving) {
    text = (
      <span className="inline-flex items-center gap-1.5">
        <Spinner className="size-3" aria-hidden="true" />
        Saving its details to your private notebook. If your wallet asks, the signature moves no funds.
      </span>
    );
  } else {
    const why =
      notebook.localReason === "declined"
        ? "you declined the notebook signature"
        : notebook.localReason === "not-indexed"
          ? "the relay keeps your notebook once your first signal is indexed"
          : notebook.localReason === "relay"
            ? "the notebook could not be reached just now"
            : notebook.localReason === "failed"
              ? "your notebook could not be opened"
              : "your notebook is locked";
    text = `Its details are kept in this browser only: ${why}.`;
    if (notebook.localReason !== "not-indexed") {
      action = (
        <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void notebook.unlock()} data-testid="notes-save">
          Save to my notebook
        </Button>
      );
    }
  }
  return (
    <p className="flex items-start gap-x-2 border-t pt-4 text-sm text-muted-foreground" role="status" data-testid="note-save" data-local={local || undefined}>
      <LockKeyholeIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0">
        {text}
        {action && <> {action}</>}
      </span>
    </p>
  );
}
