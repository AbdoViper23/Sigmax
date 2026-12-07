import { createContext, useContext } from "react";

/**
 * The phone dock's action slot (`#mobile-action-slot`), held in state by the layout so a page
 * mounted in the same commit receives the element on the layout's next render. Null on wider
 * screens, where there is no dock.
 */
export const ActionSlotContext = createContext<HTMLElement | null>(null);

export function useActionSlot(): HTMLElement | null {
  return useContext(ActionSlotContext);
}
