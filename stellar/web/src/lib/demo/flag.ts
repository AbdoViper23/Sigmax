/**
 * The demo build switch. `VITE_DEMO=1` at build (or dev) time runs the app with no relay, no RPC
 * and no real wallet, on the illustrative dataset in `./data.ts`, under a banner that says so.
 *
 * Vite inlines the value, so in a normal build every `if (DEMO)` branch is dead code and the demo
 * modules are dropped from the bundle (`grep -r "Illustrative data" web/dist` finds nothing).
 */
export const DEMO: boolean = import.meta.env.VITE_DEMO === "1";
