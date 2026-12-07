import { useId, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A labelled meter: a 6 px track with a fill, the label and the value text visible. `hint` (an info
 * button, `Hint`) sits after the label, outside it, so the meter's name stays the label alone.
 */
export function Meter({
  label,
  hint,
  valueText,
  ratio,
  tone = "default",
  testId,
}: {
  label: ReactNode;
  hint?: ReactNode;
  valueText: ReactNode;
  ratio: number;
  tone?: "default" | "warning";
  testId?: string;
}) {
  const labelId = useId();
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const pct = Math.round(clamped * 100);
  const text = typeof valueText === "string" || typeof valueText === "number" ? String(valueText) : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="inline-flex items-center gap-1">
          <span id={labelId} className="text-muted-foreground">
            {label}
          </span>
          {hint}
        </span>
        <span className="font-medium">{valueText}</span>
      </div>
      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={text}
        aria-labelledby={labelId}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className={cn("h-full rounded-full", tone === "warning" ? "bg-warning" : "bg-primary")} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
