import { LockIcon, PauseIcon, PlayIcon, RotateCcwIcon, ShieldCheckIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The hero's illustration: a signal as a leader writes it, turning into ciphertext before it leaves
 * the browser, and the two hashes that are all the chain ever stores. Every value is illustrative
 * and the card says "Example". In the real flow `prepareSignal` seals the whole signal (pair,
 * side, size, take profit, stop loss) to the enclave key from the Enclave Registry.
 *
 * Fixed row heights and tabular figures: swapping characters never reflows anything. With reduced
 * motion the card shows the sealed end state, which is the state that makes the point.
 *
 * Motion (WCAG 2.2.2): the cycle runs twice, then rests on the sealed state. A button pauses it,
 * plays it on, or replays it. It also holds still while the tab is hidden or the card is off-screen.
 * `useHeroMotion` owns this, so the hero can stop its aurora with the same switch.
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
/** `running`: animating. `paused`: the visitor paused it. `done`: it finished its cycles, or motion is reduced. */
type MotionStatus = "running" | "paused" | "done";

const STEP_MS = 120;
const CYCLE_MS = 6000;
const CYCLES = 2;

function phaseAt(elapsed: number): Phase {
  return elapsed < 1800 ? "plain" : elapsed < 3200 ? "scrambling" : "sealed";
}

export interface HeroMotion {
  phase: Phase;
  tick: number;
  status: MotionStatus;
  /** False while paused, finished, hidden or off-screen: the hero stops its own motion too. */
  moving: boolean;
  /** Pause, play on, or replay from the start. */
  toggle: () => void;
  /** Put on the card, to hold still while it is off-screen. */
  ref: RefObject<HTMLElement | null>;
}

export function useHeroMotion(): HeroMotion {
  const [phase, setPhase] = useState<Phase>("plain");
  const [tick, setTick] = useState(0);
  const [status, setStatus] = useState<MotionStatus>("running");
  const [visible, setVisible] = useState(true);
  const elapsed = useRef(0);
  const ref = useRef<HTMLElement | null>(null);

  // Reduced motion: the sealed end state, still.
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setPhase("sealed");
      setStatus("done");
    }
  }, []);

  // Hidden tab or card scrolled away: hold still (not a pause the visitor chose).
  useEffect(() => {
    let tabVisible = document.visibilityState === "visible";
    let onScreen = true;
    const update = () => setVisible(tabVisible && onScreen);
    const onVisibility = () => {
      tabVisible = document.visibilityState === "visible";
      update();
    };
    document.addEventListener("visibilitychange", onVisibility);
    let observer: IntersectionObserver | undefined;
    if (ref.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(([entry]) => {
        onScreen = !!entry?.isIntersecting;
        update();
      });
      observer.observe(ref.current);
    }
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      observer?.disconnect();
    };
  }, []);

  const moving = status === "running" && visible;

  // One timer drives the cycle: read for a beat, scramble, hold sealed; twice, then rest sealed.
  useEffect(() => {
    if (!moving) return;
    const id = window.setInterval(() => {
      elapsed.current += STEP_MS;
      if (elapsed.current >= CYCLE_MS * CYCLES) {
        elapsed.current = CYCLE_MS * CYCLES;
        setPhase("sealed");
        setStatus("done");
        return;
      }
      setTick((t) => t + 1);
      setPhase(phaseAt(elapsed.current % CYCLE_MS));
    }, STEP_MS);
    return () => window.clearInterval(id);
  }, [moving]);

  const toggle = useCallback(() => {
    setStatus((s) => {
      if (s === "running") return "paused";
      if (s === "done") {
        elapsed.current = 0;
        setPhase("plain");
      }
      return "running";
    });
  }, []);

  return { phase, tick, status, moving, toggle, ref };
}

const CONTROL = {
  running: { label: "Pause animation", short: "Pause", Icon: PauseIcon },
  paused: { label: "Play animation", short: "Play", Icon: PlayIcon },
  done: { label: "Replay animation", short: "Replay", Icon: RotateCcwIcon },
} as const;

export function SealedSignalCard({ motion, className }: { motion: HeroMotion; className?: string }) {
  const { phase, tick, status, moving } = motion;
  const sealed = phase === "sealed";
  const control = CONTROL[status];
  const [reduced, setReduced] = useState(false);
  useEffect(() => setReduced(!!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches), []);

  return (
    <figure ref={motion.ref} className={cn("relative rounded-xl border bg-card p-5 shadow-sm", className)} data-testid="example-signal">
      <div className="flex items-center justify-between gap-3">
        <figcaption className="text-sm font-semibold">A leader's signal</figcaption>
        <div className="flex items-center gap-1.5">
          {!reduced && (
            <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={motion.toggle} aria-label={control.label} data-testid="hero-motion">
              <control.Icon data-icon="inline-start" aria-hidden="true" />
              {control.short}
            </Button>
          )}
          <Badge variant="outline" className="text-muted-foreground">
            Example
          </Badge>
        </div>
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
              <span className="text-accent-foreground">Sealed: only the enclave can read it</span>
            </>
          ) : (
            <>
              <LockIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{phase === "scrambling" ? "Encrypting in the browser…" : "Before it leaves the browser"}</span>
            </>
          )}
        </div>

        {/* No aria-live: this animates, and announcing every step would drown a screen reader. The
            sr-only sentence below carries the meaning instead. */}
        <dl className="flex flex-col gap-2.5" aria-hidden="true">
          {ROWS.map((row, i) => (
            <div key={row.label} className="flex h-5 items-center justify-between gap-3 text-sm">
              <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
              <dd
                className={cn(
                  "min-w-0 flex-1 truncate text-right tabular-nums",
                  phase === "plain" ? "text-foreground" : "font-mono text-xs",
                  phase === "scrambling" && "text-accent-foreground",
                  phase === "scrambling" && moving && "cipher-flicker",
                  sealed && "tracking-widest text-muted-foreground",
                )}
              >
                {/* At rest the values read as hidden, not as data: dots, one per character. */}
                {phase === "plain" ? row.value : phase === "scrambling" ? scramble(row.value.length, tick + i * 7) : "•".repeat(Math.min(row.value.length, 10))}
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
        <div className="truncate rounded-md border bg-background px-2.5 py-1.5 font-mono text-foreground/80">commitment {scramble(40, 7)}…</div>
        <div className="truncate rounded-md border bg-background px-2.5 py-1.5 font-mono text-foreground/80">ciphertext hash {scramble(36, 3)}…</div>
      </div>
    </figure>
  );
}
