import { LockIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Card, CardAction, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** A titled card on the vault page: an h2, an optional sentence, and one action at the right. */
export function Section({
  title,
  description,
  action,
  children,
  className,
  id,
  ...rest
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
} & { "data-testid"?: string }) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <Card id={id} aria-labelledby={headingId} role={id ? "region" : undefined} className={cn("gap-4", className)} data-testid={rest["data-testid"]}>
      <CardHeader>
        <h2 id={headingId} className="text-base leading-normal font-semibold">
          {title}
        </h2>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="gap-4">{children}</CardContent>
    </Card>
  );
}

/** Why a control is off for this visitor, said next to it (never only in a tooltip). */
export function OwnerOnlyNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** A label and its value, stacked: the building block of the vault's figures. */
export function Figure({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm font-medium">{children}</dd>
    </div>
  );
}
