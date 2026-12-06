import { Link } from "@tanstack/react-router";
import { CircleAlertIcon } from "lucide-react";

import { Card } from "@/components/ui/card";
import { RESULTS_NOT_SHOWN, RISKS, type RiskId } from "@/lib/copy";
import { cn } from "@/lib/utils";

/**
 * The one list of what can go wrong (`lib/copy.ts`), in three densities: `cards` (title and full
 * explanation, the network page), `list` (one sentence each, the review step) and `compact`
 * (one sentence each, small, for a side panel). `only` picks a subset, in the list's order.
 */
export function RiskList({ density = "list", only, className }: { density?: "cards" | "list" | "compact"; only?: RiskId[]; className?: string }) {
  const risks = only ? RISKS.filter((r) => only.includes(r.id)) : RISKS;
  if (density === "cards") {
    return (
      <ul className={cn("grid gap-3 md:grid-cols-2", className)} data-testid="risks">
        {risks.map((r) => (
          <li key={r.id}>
            <Card className="h-full flex-row gap-3 px-(--card-spacing)">
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
              <div>
                <h3 className="font-semibold">{r.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{r.body}</p>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className={cn("flex flex-col gap-2 text-sm text-muted-foreground", className)}>
      {risks.map((r) => (
        <li key={r.id} className="flex gap-2">
          {density === "compact" ? (
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
          )}
          <span>{r.short}</span>
        </li>
      ))}
    </ul>
  );
}

/** The one sentence about performance, with a link to what the chain does prove. */
export function NoResultsYet({ className }: { className?: string }) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      {RESULTS_NOT_SHOWN}{" "}
      <Link to="/network" className="font-medium text-foreground underline underline-offset-4">
        What the chain proves
      </Link>
    </p>
  );
}
