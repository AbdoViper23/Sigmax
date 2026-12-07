import type { ReactNode } from "react";

import { CopyButton } from "@/components/sigmax/CopyButton";
import type { Tone } from "@/components/sigmax/StatusBadge";
import { cn } from "@/lib/utils";

/** One section of the transparency page: an h2 with an anchor, a sentence, then its content. */
export function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex scroll-mt-20 flex-col gap-4" data-testid={`network-${id}`}>
      <div>
        {/* Focusable from script only: a link to this section moves keyboard focus here. */}
        <h2 id={`${id}-title`} tabIndex={-1} className="rounded-sm text-xl font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
          {title}
        </h2>
        {description && <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** A label and a value, stacked on phones and side by side from `sm`. */
export function Fact({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid gap-1 py-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4", className)}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

export function Facts({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn("divide-y rounded-xl border bg-card px-4", className)}>{children}</dl>;
}

/**
 * A hex value (key, hash): shortened on phones, whole from `md`, with a copy button. The full
 * value is always in the accessible name and the title.
 */
export function Hex({ value, label, full = false }: { value: string; label: string; full?: boolean }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 align-middle">
      <span className="min-w-0 font-mono text-xs break-all" translate="no" title={value}>
        {full ? (
          value
        ) : (
          <>
            <span className="md:hidden">
              {value.slice(0, 10)}…{value.slice(-8)}
            </span>
            <span className="hidden md:inline">{value}</span>
          </>
        )}
      </span>
      <CopyButton value={value} label={`Copy ${label}`} />
    </span>
  );
}

const dot: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-muted-foreground/50",
};

/** A short verdict in words, with a coloured dot repeating it. */
export function Verdict({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium">
      <span className={cn("size-2 shrink-0 rounded-full", dot[tone])} aria-hidden="true" />
      {children}
    </span>
  );
}

export { dot as toneDot };
