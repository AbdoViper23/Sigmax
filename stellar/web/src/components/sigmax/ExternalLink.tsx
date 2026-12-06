import { ArrowUpRightIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

/** A link that leaves the app: new tab, no referrer, and an icon so the reader knows. */
export function ExternalLink({ className, children, icon = true, ...props }: ComponentProps<"a"> & { icon?: boolean }) {
  return (
    <a
      target="_blank"
      rel="noreferrer noopener"
      className={cn("inline-flex items-center gap-0.5 underline-offset-4 hover:underline focus-visible:underline", className)}
      {...props}
    >
      {children}
      {icon && <ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
