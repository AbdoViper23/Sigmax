import { toast } from "@/components/ui/toast";

/** What every write says in the demo build: nothing is signed, nothing is sent. */
export const DEMO_DISABLED = "Disabled in the demo.";

let lastShown = 0;

/**
 * Tell the person that this action does nothing in the demo: one toast, even when two layers stop
 * the same click (the page's guard and the relay or chain backstop).
 */
export function demoBlocked(): void {
  const now = Date.now();
  if (now - lastShown < 1_000) return;
  lastShown = now;
  toast.add({ title: DEMO_DISABLED, description: "Nothing was signed or sent: this demo runs on illustrative data.", type: "info", timeout: 4_000 });
}
