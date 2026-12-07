import { useSyncExternalStore } from "react";

/** True while `query` matches (for example `(min-width: 64rem)`, Tailwind's `lg`); false without `matchMedia`. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const m = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query) : null;
      m?.addEventListener("change", onChange);
      return () => m?.removeEventListener("change", onChange);
    },
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

/** Tailwind's `lg` breakpoint: the studio's two-column layout. */
export const WIDE = "(min-width: 64rem)";

/** Below Tailwind's `md` breakpoint: a phone-sized screen. */
export const NARROW = "(max-width: 47.99rem)";
