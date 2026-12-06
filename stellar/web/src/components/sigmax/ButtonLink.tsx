import { createLink } from "@tanstack/react-router";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { Button, buttonVariants } from "@/components/ui/button";

type AnchorButtonProps = Omit<ComponentProps<"a">, "className"> & VariantProps<typeof buttonVariants> & { className?: string };

/** A shadcn `Button` rendered as an `<a>` (Base UI `render`, `nativeButton={false}`). */
function AnchorButton({ variant, size, className, ref, ...props }: AnchorButtonProps) {
  return <Button nativeButton={false} variant={variant} size={size} className={className} render={<a ref={ref} {...props} />} />;
}

/**
 * Navigation that looks like a button: a typed router link (`to`, `params`, `search`), so it keeps
 * Cmd/Ctrl-click and middle-click. Use it for every button-styled link, never `onClick={navigate}`.
 *
 *   <ButtonLink to="/leaders/$address/follow" params={{ address }} size="lg">Copy this leader</ButtonLink>
 */
export const ButtonLink = createLink(AnchorButton);
