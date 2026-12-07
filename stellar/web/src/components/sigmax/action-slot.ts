import { createContext, useContext } from "react";

/**
 * The phone dock's action slot (`#mobile-action-slot`), held in state by the layout so a page
 * mounted in the same commit receives the element on the layout's next render. `undefined` means
 * no layout provides a slot; `null` means a layout does but the element is not there yet (or there
 * is no dock on wider screens).
 */
export const ActionSlotContext = createContext<HTMLElement | null | undefined>(undefined);

/** The dock's action slot: `undefined` without a provider, `null` while the element is missing. */
export function useActionSlot(): HTMLElement | null | undefined {
  return useContext(ActionSlotContext);
}
