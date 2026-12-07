import { cn } from "@/lib/utils";

/**
 * The four staggered bands of the Sigmax mark, muted, with the third in emerald. Sits above the title
 * of an empty state. Decorative, so hidden from assistive tech.
 */
export function EmptyArt({ className }: { className?: string }) {
  return (
    <svg viewBox="19 20 62 62" aria-hidden="true" focusable="false" className={cn("w-[72px]", className)}>
      <rect x="33" y="20" width="48" height="11" rx="1.5" className="fill-muted-foreground/25" />
      <rect x="19" y="37" width="48" height="11" rx="1.5" className="fill-muted-foreground/25" />
      <rect x="33" y="54" width="48" height="11" rx="1.5" className="fill-primary" />
      <rect x="19" y="71" width="48" height="11" rx="1.5" className="fill-muted-foreground/25" />
    </svg>
  );
}
