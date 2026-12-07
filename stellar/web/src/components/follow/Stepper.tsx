import { CheckIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * The follow flow's steps in a row: a numbered dot per step joined by a hairline, as in the earlier
 * Sigmax app. Steps already done are buttons back to them while `canGoBack` allows it; the current
 * one carries `aria-current="step"`. On phones only the current step's label shows.
 */
export function Stepper({
  steps,
  current,
  finished = false,
  canGoBack,
  onSelect,
}: {
  steps: readonly string[];
  current: number;
  /** The flow is complete: the current (last) step shows a check like the others. */
  finished?: boolean;
  canGoBack: boolean;
  onSelect: (index: number) => void;
}) {
  return (
    <nav aria-label="Steps to copy this leader">
      <ol className="flex items-center gap-2 sm:gap-3">
        {steps.map((label, i) => {
          const done = i < current || (finished && i === current);
          const active = i === current;
          const dot = (
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums transition-colors",
                active && !done && "border-foreground bg-foreground text-background",
                done && "border-primary bg-primary text-primary-foreground",
                !active && !done && "bg-card text-muted-foreground",
              )}
              aria-hidden="true"
            >
              {done ? <CheckIcon className="size-3.5" /> : i + 1}
            </span>
          );
          const text = (
            <span className={cn("text-sm whitespace-nowrap", active ? "font-medium text-foreground" : "text-muted-foreground", !active && "sr-only sm:not-sr-only")}>
              {label}
            </span>
          );
          return (
            <li key={label} className="flex min-w-0 items-center gap-2 sm:gap-3" aria-current={active ? "step" : undefined}>
              {done && !active && canGoBack ? (
                <button
                  type="button"
                  onClick={() => onSelect(i)}
                  className="flex items-center gap-2 rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  aria-label={`Step ${i + 1}, ${label}: done. Go back to it`}
                >
                  {dot}
                  {text}
                </button>
              ) : (
                <span className="flex items-center gap-2">
                  {dot}
                  {text}
                  <span className="sr-only">{done ? ": done" : active ? ": current step" : ""}</span>
                </span>
              )}
              {i < steps.length - 1 && <span className="h-px w-4 shrink-0 bg-border sm:w-6" aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
