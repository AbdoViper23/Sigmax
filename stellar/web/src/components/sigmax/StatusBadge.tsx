import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

/**
 * A short status word with a coloured dot. The word carries the meaning; the colour repeats it.
 * Status words and tones live with their data (for example `statusLabel`/`statusTone` in `lib/portfolio.ts`).
 */
export function StatusBadge({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <Badge variant={tone === "neutral" ? "outline" : tone} className={cn("gap-1.5", className)}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", tone === "neutral" ? "bg-muted-foreground" : "bg-current")} />
      {children}
    </Badge>
  );
}
