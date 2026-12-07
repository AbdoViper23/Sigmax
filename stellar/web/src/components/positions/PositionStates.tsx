import type { UseQueryResult } from "@tanstack/react-query";
import { HistoryIcon, LineChartIcon } from "lucide-react";
import type { ReactNode } from "react";

import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RelayError } from "@/lib/relay";

/**
 * The four states of a positions read, said one way everywhere: loading, "still reading the
 * chain" (503), an error with a retry, or the data. `data` null (the relay does not serve
 * positions for this address, or answered in a shape this app cannot read) renders `unavailable`
 * (default: nothing). A 401 is left to the caller through `onUnauthorized` (the studio signs in
 * again once); without it, it reads as an error.
 *
 * Usage: `<PositionsBoundary query={q} loadingLabel="Loading finished trades…" errorTitle="Finished trades could not be loaded">{(positions) => …}</PositionsBoundary>`
 */
export function PositionsBoundary<T>({
  query,
  loadingLabel = "Loading trades…",
  errorTitle = "Trades could not be loaded",
  unavailable = null,
  onUnauthorized,
  children,
}: {
  query: UseQueryResult<T | null, unknown>;
  loadingLabel?: string;
  errorTitle?: string;
  unavailable?: ReactNode;
  onUnauthorized?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <LoadingState label={loadingLabel} rows={3} />;
  if (query.isError) {
    const e = query.error;
    if (e instanceof RelayError && e.status === 503) return <StillReading onRetry={() => void query.refetch()} />;
    if (e instanceof RelayError && e.status === 401 && onUnauthorized !== undefined) return <>{onUnauthorized}</>;
    return <ErrorState title={errorTitle} error={e} onRetry={() => void query.refetch()} />;
  }
  if (query.data === null) return <>{unavailable}</>;
  return <>{children(query.data)}</>;
}

/** The relay is catching up with recent ledgers (HTTP 503). */
export function StillReading({ onRetry }: { onRetry: () => void }) {
  return (
    <Alert variant="info" role="none">
      <HistoryIcon aria-hidden="true" />
      <AlertTitle>Still reading the chain</AlertTitle>
      <AlertDescription>
        <p>Sigmax&apos;s relay is catching up with recent ledgers. Trades appear here in a minute.</p>
        <Button size="sm" variant="outline" onClick={onRetry} className="mt-2">
          Check again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** No open trade. `who`: whose trades ("this vault", "your followers' vaults"). */
export function NoOpenTrades({ who = "this vault", action, className }: { who?: string; action?: ReactNode; className?: string }) {
  return (
    <EmptyState
      icon={LineChartIcon}
      title="No open trades"
      description={`When a signal buys an asset in ${who}, the trade appears here with its entry price and how it is doing.`}
      action={action}
      className={className ?? "border-dashed p-8"}
    />
  );
}

/** No finished trade yet. */
export function NoFinishedTrades({ description, className }: { description?: ReactNode; className?: string }) {
  return (
    <EmptyState
      icon={HistoryIcon}
      title="No finished trades yet"
      description={description ?? "A trade is listed here once it is fully sold, with its entry and exit prices and its result."}
      className={className ?? "border-dashed p-8"}
    />
  );
}
