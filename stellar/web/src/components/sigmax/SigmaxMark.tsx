import { cn } from "@/lib/utils";

/**
 * The Sigmax mark: four staggered cipher bands, one in emerald, as in the earlier app. Decorative
 * next to the word "Sigmax", so it is hidden from assistive tech.
 */
export function SigmaxMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false" className={cn("size-6", className)}>
      <rect x="33" y="20" width="48" height="11" rx="1.5" className="fill-foreground" />
      <rect x="19" y="37" width="48" height="11" rx="1.5" className="fill-foreground" />
      <rect x="33" y="54" width="48" height="11" rx="1.5" className="fill-primary" />
      <rect x="19" y="71" width="48" height="11" rx="1.5" className="fill-foreground" />
    </svg>
  );
}
