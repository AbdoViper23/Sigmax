import { memo } from "react";

import { stellarIdenticon } from "@/lib/identicon";
import { cn } from "@/lib/utils";

/**
 * The picture of a Stellar address: LOBSTR's identicon (see `lib/identicon.ts`), drawn as one SVG
 * path on a light tile, so it matches what the account's owner sees in their wallet. Same address,
 * same picture, on every page and every machine, with no network request. Decorative: the
 * address text beside it carries the meaning.
 */
export const AddressAvatar = memo(function AddressAvatar({ address, size = 24, className }: { address: string; size?: number; className?: string }) {
  const { matrix, color } = stellarIdenticon(address);
  // 7 cells inside a 9-unit tile: one unit of margin around the grid.
  let d = "";
  matrix.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x + 1} ${y + 1}h1v1h-1z`)));
  return (
    <svg
      viewBox="0 0 9 9"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      shapeRendering="crispEdges"
      className={cn("shrink-0 rounded-[22%] bg-card ring-1 ring-foreground/10", className)}
    >
      <path d={d} fill={color} />
    </svg>
  );
});
