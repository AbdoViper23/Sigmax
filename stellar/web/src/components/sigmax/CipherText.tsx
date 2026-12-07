import { useEffect, useState } from "react";

import { useMediaQuery } from "@/lib/media";
import { cn } from "@/lib/utils";

const HEX = "0123456789abcdef";

/** `length` hex characters from a small xorshift stream keyed on `seed`: the same seed, the same text. */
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

const STEP_MS = 75;
/** How long a run scrambles before it settles: 900 ms. */
const FRAMES = 12;

/**
 * Illustrative ciphertext: random hex, never derived from any real value (only `length` and `seed`
 * shape it, so a caller must never pass a real value's length). While `running` it scrambles for
 * 900 ms, then settles on the hex its seed gives. With reduced motion it shows the settled hex at
 * once. Decorative: callers hide it from assistive technology and say what it stands for in words.
 */
export function CipherText({ length, seed, running, className }: { length: number; seed: number; running: boolean; className?: string }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const animate = running && !reduced;
  const [frame, setFrame] = useState(() => (animate ? 0 : FRAMES));

  useEffect(() => {
    if (!animate) return;
    let f = 0;
    const id = window.setInterval(() => {
      f += 1;
      setFrame(f);
      if (f >= FRAMES) window.clearInterval(id);
    }, STEP_MS);
    return () => window.clearInterval(id);
  }, [animate]);

  const settled = !animate || frame >= FRAMES;
  return (
    <span className={cn("font-mono tabular-nums", className)} translate="no">
      {scramble(length, settled ? seed : seed + frame * 7919)}
    </span>
  );
}
