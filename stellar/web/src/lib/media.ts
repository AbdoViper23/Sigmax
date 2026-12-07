import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";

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

/** Tailwind's `@2xl` container size: a container this wide holds a table instead of a stacked list. */
export const CONTAINER_WIDE_REM = 42;

/**
 * True while the element in `ref` is at least `minRem` wide (its content box, as a CSS container
 * query measures it), so a component can mount the one layout that fits instead of two hidden by
 * CSS. Measured before the first paint, then on every resize; false until then and without
 * `ResizeObserver` past the first measure.
 */
export function useContainerWide(ref: RefObject<HTMLElement | null>, minRem = CONTAINER_WIDE_REM): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const contentWidth = () => {
      const s = getComputedStyle(el);
      return el.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0);
    };
    setWide(contentWidth() >= minRem * rem());
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width;
      if (width !== undefined) setWide(width >= minRem * rem());
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, minRem]);
  return wide;
}
