import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { NARROW, useMediaQuery } from "@/lib/media";
import { useActionSlot } from "./action-slot";

/**
 * A page's primary action. From 768 px it renders in place; on phones it moves into the dock above
 * the bottom tabs so it stays reachable. One mounted copy either way.
 */
export function PageAction({ children }: { children: ReactNode }) {
  const narrow = useMediaQuery(NARROW);
  const slot = useActionSlot();
  if (!narrow || slot === undefined) return <>{children}</>;
  if (slot === null) return null;
  return createPortal(<div className="flex gap-2 px-4 py-2 [&>*]:flex-1">{children}</div>, slot);
}
