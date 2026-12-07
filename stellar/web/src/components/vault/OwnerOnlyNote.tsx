import { LockIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Why a control is off for this visitor, said next to it (never only in a tooltip). */
export function OwnerOnlyNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
