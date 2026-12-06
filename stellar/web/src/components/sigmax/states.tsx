import { CircleAlertIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Nothing to show yet, and what to do about it. Always give an action when one exists. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  headingLevel,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** Render the title as a heading: 1 when the empty state is the whole page (404), 2 under a page h1. */
  headingLevel?: 1 | 2 | 3;
  className?: string;
}) {
  const Heading = headingLevel ? (`h${headingLevel}` as const) : null;
  return (
    <Empty className={cn("border bg-card", className)}>
      <EmptyHeader>
        {Icon && (
          <EmptyMedia variant="icon" className="bg-accent text-accent-foreground">
            <Icon aria-hidden="true" />
          </EmptyMedia>
        )}
        <EmptyTitle>{Heading ? <Heading className="font-[inherit] text-[length:inherit]">{title}</Heading> : title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/**
 * A read failed. Says what failed (`title`) and why (the error's own message, which the relay and
 * the chain write for people), with a retry when one makes sense.
 */
export function ErrorState({
  title = "This could not be loaded",
  error,
  onRetry,
  className,
}: {
  title?: string;
  error: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <Alert variant="destructive" className={className}>
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="break-words">{errorMessage(error)}</AlertDescription>
      {onRetry && (
        <AlertAction>
          <Button size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}

/** Placeholder lines while a read is in flight. Announced once to screen readers as `label`. */
export function LoadingState({ label = "Loading…", rows = 3, className }: { label?: string; rows?: number; className?: string }) {
  return (
    <div role="status" aria-live="polite" className={cn("flex flex-col gap-3", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={cn("h-4", i % 3 === 2 ? "w-2/5" : i % 2 ? "w-3/5" : "w-4/5")} />
      ))}
    </div>
  );
}
