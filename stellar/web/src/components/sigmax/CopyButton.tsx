import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * Copies `value` to the clipboard. The icon turns into a check for a moment and a polite live
 * region says "Copied", so the confirmation does not rely on the icon alone.
 */
export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(t);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
  };

  return (
    <>
      <Button type="button" variant="ghost" size="icon-xs" onClick={copy} aria-label={label} title={label} className="text-muted-foreground">
        {state === "copied" ? <CheckIcon className="text-success" /> : <CopyIcon />}
      </Button>
      <span className="sr-only" aria-live="polite">
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed: select the text and copy it by hand." : ""}
      </span>
    </>
  );
}
