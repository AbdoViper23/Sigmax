import type { ReactNode } from "react";

import { Card, CardAction, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * A titled panel: a card whose title is an h2 at card-title size (`text-base font-semibold`), an
 * optional sentence, one action at the right, then its content. With `id` it is a named region.
 */
export function Section({
  title,
  description,
  action,
  children,
  className,
  id,
  ...rest
}: {
  title: ReactNode;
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

/** A label and its value, stacked: the building block of a panel's figures. */
export function Figure({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm font-medium">{children}</dd>
    </div>
  );
}
