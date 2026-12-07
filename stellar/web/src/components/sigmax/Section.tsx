import { useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";

import { Card, CardAction, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/**
 * A titled panel: a card whose title is an h2 at card-title size (`text-base font-semibold`), an
 * optional sentence, one action at the right, then its content. With `id` it is a named region.
 * `hint` (an info button, `Hint`) sits beside the h2, never inside it, so the heading's and the
 * region's names stay the title alone.
 */
export function Section({
  title,
  description,
  action,
  hint,
  children,
  className,
  id,
  collapsible,
  ...rest
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
  /**
   * Folds the content behind the header; `summary` shows at the right and `description` stays
   * visible when folded. Do not combine with `action` or `hint`. `defaultOpen` turning true later
   * opens the panel (the reader's own folding is kept otherwise).
   */
  collapsible?: { defaultOpen: boolean; summary?: ReactNode };
} & { "data-testid"?: string }) {
  const headingId = id ? `${id}-title` : undefined;
  if (collapsible) {
    return (
      <CollapsibleSection
        title={title}
        description={description}
        className={className}
        id={id}
        headingId={headingId}
        defaultOpen={collapsible.defaultOpen}
        summary={collapsible.summary}
        testId={rest["data-testid"]}
      >
        {children}
      </CollapsibleSection>
    );
  }
  const heading = (
    <h2 id={headingId} className="text-base leading-normal font-semibold">
      {title}
    </h2>
  );
  return (
    <Card id={id} aria-labelledby={headingId} role={id ? "region" : undefined} className={cn("gap-4", className)} data-testid={rest["data-testid"]}>
      <CardHeader>
        {hint ? (
          <div className="flex items-center gap-1">
            {heading}
            {hint}
          </div>
        ) : (
          heading
        )}
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="gap-4">{children}</CardContent>
    </Card>
  );
}

/**
 * The folding `Section`. Its open state is held here (controlled), so a `defaultOpen` that turns
 * true after mounting (a hand-over that becomes pending) opens it without remounting anything.
 */
function CollapsibleSection({
  title,
  description,
  className,
  id,
  headingId,
  defaultOpen,
  summary,
  testId,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  className?: string;
  id?: string;
  headingId?: string;
  defaultOpen: boolean;
  summary?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [wasDefaultOpen, setWasDefaultOpen] = useState(defaultOpen);
  if (wasDefaultOpen !== defaultOpen) {
    setWasDefaultOpen(defaultOpen);
    if (defaultOpen) setOpen(true);
  }
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<Card id={id} aria-labelledby={headingId} role={id ? "region" : undefined} className={cn("gap-4", className)} data-testid={testId} />}
    >
      <CardHeader>
        <h2 id={headingId} className="col-span-full text-base leading-normal font-semibold">
          <CollapsibleTrigger
            data-testid={id ? `${id}-toggle` : undefined}
            className="group flex w-full items-center justify-between gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>{title}</span>
            <span className="flex items-center gap-2 text-sm font-normal text-muted-foreground">
              {summary}
              <ChevronDownIcon className="size-4 transition-transform group-data-[panel-open]:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
            </span>
          </CollapsibleTrigger>
        </h2>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CollapsibleContent hiddenUntilFound>
        <CardContent className="gap-4">{children}</CardContent>
      </CollapsibleContent>
    </Collapsible>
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
