import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** The content column every page uses, below the header. */
export function Page({ children, className, narrow = false }: { children: ReactNode; className?: string; narrow?: boolean }) {
  return <div className={cn("mx-auto w-full px-4 py-10 md:py-14", narrow ? "max-w-3xl" : "max-w-6xl", className)}>{children}</div>;
}

/**
 * The top of a page: one h1, an optional sentence saying what the page is for, and actions on the
 * right (they wrap below on phones). `media` sits left of the title (for example an avatar).
 */
export function PageHeader({
  title,
  description,
  actions,
  media,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  media?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("mb-8 flex flex-col gap-4 md:flex-row md:items-end md:justify-between", className)}>
      <div className="flex min-w-0 items-start gap-4">
        {media}
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">{title}</h1>
          {description && <p className="mt-2 max-w-[65ch] text-muted-foreground">{description}</p>}
          {children}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
