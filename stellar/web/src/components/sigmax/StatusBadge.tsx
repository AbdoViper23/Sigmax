import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import type { JobStatus, VaultResult } from "@/lib/relay";
import { cn } from "@/lib/utils";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

/**
 * A short status word with a coloured dot. The word carries the meaning; the colour repeats it.
 * Use the tone helpers below so the same status always gets the same colour.
 */
export function StatusBadge({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <Badge variant={tone === "neutral" ? "outline" : tone} className={cn("gap-1.5", className)}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", tone === "neutral" ? "bg-muted-foreground" : "bg-current")} />
      {children}
    </Badge>
  );
}

export const jobTone = (s: JobStatus): Tone =>
  s === "done" ? "success" : s === "partial" ? "warning" : s === "failed" ? "danger" : "info";

export const jobLabel: Record<JobStatus, string> = {
  "waiting-for-commit": "Waiting for commit",
  executing: "Executing",
  done: "Done",
  partial: "Partly done",
  failed: "Failed",
};

export const resultTone = (s: VaultResult["status"]): Tone => (s === "submitted" ? "success" : s === "skipped" ? "warning" : "danger");

/** How a follower vault stands, in the order the vault page checks it. */
export type VaultStatus = "copying" | "paused" | "expired" | "limited";
export const vaultTone: Record<VaultStatus, Tone> = { copying: "success", paused: "warning", expired: "danger", limited: "warning" };
export const vaultLabel: Record<VaultStatus, string> = { copying: "Copying", paused: "Paused", expired: "Delegation ended", limited: "Limited view" };
