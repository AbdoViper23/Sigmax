import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { Progress, ProgressLabel } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { indexProgress } from "@/lib/leaders";
import { qk } from "@/lib/queries";
import { relay } from "@/lib/relay";
import { cardClass } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The relay answered 503: it is still reading the chain for the first time. Not an error. Polls
 * `/index/status` every few seconds, shows how far it has read, and calls `onReady` once it is done
 * so the page can read again.
 */
export function IndexingState({ onReady }: { onReady: () => void }) {
  const status = useQuery({
    queryKey: qk.indexStatus(),
    queryFn: ({ signal }) => relay.indexStatus({ signal }),
    refetchInterval: (q) => (q.state.data?.ready ? false : 3000),
    staleTime: 0,
  });
  const ready = status.data?.ready === true;
  useEffect(() => {
    if (ready) onReady();
  }, [ready, onReady]);

  const progress = indexProgress(status.data);
  const pct = progress === null ? null : Math.round(progress * 100);
  return (
    <div className={cn(cardClass, "flex flex-col gap-4")} data-testid="indexing">
      <div className="flex items-center gap-3">
        <Spinner aria-hidden="true" className="text-primary" />
        <h2 className="font-semibold">Reading the chain…</h2>
      </div>
      <p className="max-w-[65ch] text-sm text-muted-foreground">
        The Sigmax relay is reading every signal, vault and copied trade from Stellar for the first time. This takes about a minute; the page fills in
        by itself when it is done.
      </p>
      <Progress value={pct} aria-label="How much of the chain the relay has read" className="max-w-md">
        <ProgressLabel className="text-xs font-normal text-muted-foreground tabular-nums">
          {pct === null ? "Starting" : `${pct}% read`}
          {status.data && `. Found so far: ${status.data.signals} signals, ${status.data.swaps} copied trades.`}
        </ProgressLabel>
      </Progress>
    </div>
  );
}
