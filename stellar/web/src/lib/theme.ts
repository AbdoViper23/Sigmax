import { useCallback, useEffect, useState } from "react";

import { readText, storageKeys, writeText } from "./storage";

export type Theme = "light" | "dark";

const THEME_COLOR: Record<Theme, string> = { light: "#fbfbf9", dark: "#0c0f12" };

/** A stored "light" or "dark" wins; anything else (nothing chosen yet) follows the system. */
export function resolveTheme(stored: string | null, systemDark: boolean): Theme {
  if (stored === "light" || stored === "dark") return stored;
  return systemDark ? "dark" : "light";
}

const query = () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null);

function current(): Theme {
  return resolveTheme(readText(storageKeys.theme), query()?.matches ?? false);
}

/** Toggles `.dark` on <html> and the browser's theme colour. */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[theme]);
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(current);

  useEffect(() => applyTheme(theme), [theme]);

  // Until the user chooses, follow the system as it changes.
  useEffect(() => {
    const mq = query();
    if (!mq) return;
    const onChange = () => {
      if (readText(storageKeys.theme) === null) setTheme(current());
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const toggle = useCallback(() => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    writeText(storageKeys.theme, next);
    setTheme(next);
  }, [theme]);

  return { theme, toggle };
}
