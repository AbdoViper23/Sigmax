import { LockIcon, ShieldCheckIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * The hero's illustration: a signal as a leader writes it, turning into ciphertext before it leaves
 * the browser, and the two hashes that are all the chain ever stores. Every value is illustrative
 * and the card says "Example". In the real flow `prepareSignal` seals the whole signal (pair,
 * side, size, take profit, stop loss) to the enclave key from the Enclave Registry.
 *
 * Fixed row heights and tabular figures: swapping characters never reflows anything. With reduced
 * motion the card shows the sealed end state, which is the state that makes the point.
 */

const ROWS = [
  { label: "Pair", value: "XLM / USDC" },
  { label: "Side", value: "Buy" },
  { label: "Size", value: "25% of balance" },
  { label: "Take profit", value: "0.4180" },
  { label: "Stop loss", value: "0.3725" },
] as const;

const HEX = "0123456789abcdef";

/** Same length as the plaintext, so a row never resizes. A small xorshift stream keyed on the seed. */
function scramble(length: number, seed: number): string {
  let x = (seed * 2654435761) >>> 0 || 1;
  let out = "";
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out += HEX[(x >>> 0) % 16];
  }
  return out;
}

type Phase = "plain" | "scrambling" | "sealed";

function useSealCycle(): { phase: Phase; tick: number } {
  const [phase, setPhase] = useState<Phase>("plain");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setPhase("sealed");
      return;
    }
    // One timer drives the cycle: read for a beat, scramble, hold sealed, repeat.
    let elapsed = 0;
    const id = window.setInterval(() => {
      elapsed += 120;
      setTick((t) => t + 1);
      if (elapsed < 1800) setPhase("plain");
      else if (elapsed < 3200) setPhase("scrambling");
      else if (elapsed < 6000) setPhase("sealed");
      else elapsed = 0;
    }, 120);
    return () => window.clearInterval(id);
  }, []);
  return { phase, tick };
}

export function SealedSignalCard({ className }: { className?: string }) {
  const { phase, tick } = useSealCycle();
  const sealed = phase === "sealed";
  return (
    <figure className={cn("relative rounded-xl border bg-card p-5 shadow-sm", className)} data-testid="example-signal">
      <div className="flex items-center justify-between gap-3">
        <figcaption className="text-sm font-semibold">A leader's signal</figcaption>
        <Badge variant="outline" className="text-muted-foreground">
          Example
        </Badge>
      </div>

      <div
        className={cn(
          "mt-4 rounded-lg border p-4 transition-colors duration-300",
          sealed ? "border-primary/40 bg-primary/5" : "border-dashed bg-muted/40",
        )}
      >
        <div className="mb-3 flex h-4 items-center gap-1.5 text-xs font-medium" aria-hidden="true">
          {sealed ? (
            <>
              <ShieldCheckIcon className="size-3.5 shrink-0 text-primary" />
              <span className="text-accent-foreground">Sealed to the enclave key</span>
            </>
          ) : (
            <>
              <LockIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{phase === "scrambling" ? "Encrypting in the browser…" : "Before it leaves the browser"}</span>
            </>
          )}
        </div>

        {/* No aria-live: this loops, and announcing every cycle would drown a screen reader. The
            sr-only sentence below carries the meaning instead. */}
        <dl className="flex flex-col gap-2.5" aria-hidden="true">
          {ROWS.map((row, i) => (
            <div key={row.label} className="flex h-5 items-center justify-between gap-3 text-sm">
              <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
              <dd
                className={cn(
                  "min-w-0 flex-1 truncate text-right tabular-nums",
                  phase === "plain" ? "text-foreground" : "font-mono text-xs text-accent-foreground",
                  phase === "scrambling" && "cipher-flicker",
                )}
              >
                {phase === "plain" ? row.value : scramble(row.value.length, tick + i * 7)}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <p className="sr-only">
        An example: a leader's pair, side, size, take profit and stop loss are encrypted in their own browser before publication. Only the
        enclave can read them; the chain stores two hashes.
      </p>

      <div className="mt-4 flex flex-col gap-1.5 text-xs" aria-hidden="true">
        <div className="text-muted-foreground">What the Signal Registry stores</div>
        <div className={cn("truncate rounded-md border bg-background px-2.5 py-1.5 font-mono text-foreground/80", sealed && "seal-glow")}>
          commitment {scramble(40, 7)}…
        </div>
        <div className="truncate rounded-md border bg-background px-2.5 py-1.5 font-mono text-foreground/80">ciphertext hash {scramble(36, 3)}…</div>
      </div>
    </figure>
  );
}
