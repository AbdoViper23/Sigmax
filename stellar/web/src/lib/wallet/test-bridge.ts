/**
 * Test wallet bridge, for development builds only.
 *
 * End-to-end tests (stellar/scripts/e2e-web.ts) install `window.__sigmaxTestWallet` with
 * Playwright's `exposeFunction`, so the secret key stays in Node and every signature is made there.
 * The provider imports this module only behind `import.meta.env.DEV`, which Vite replaces with
 * `false` in a production build; the branch and this module are then dropped from the bundle.
 * `pnpm --filter @sigmax/stellar-web build && grep -r __sigmaxTestWallet web/dist` must find nothing.
 */

import { WalletError, type WalletAdapter } from "./adapter";

export interface TestWallet {
  address(): Promise<string>;
  signTransaction(txXdr: string, networkPassphrase: string): Promise<string>;
  /** Optional: the network the test wallet claims to be on, to test the wrong-network warning. */
  networkPassphrase?(): Promise<string>;
}

declare global {
  interface Window {
    __sigmaxTestWallet?: TestWallet;
  }
}

/** The bridge as a wallet adapter, or null when the page has no bridge installed. */
export function testBridgeAdapter(): WalletAdapter | null {
  const bridge = window.__sigmaxTestWallet;
  if (!bridge) return null;
  console.info("[sigmax] test wallet bridge active (development build)");
  return {
    kind: "test",
    restore: async () => (await bridge.address()) || null,
    connect: async () => {
      const a = await bridge.address();
      if (!a) throw new WalletError("The test wallet bridge returned no address.", "failed");
      return a;
    },
    // Without `networkPassphrase` the bridge signs for whatever network it is handed (no warning).
    networkPassphrase: async () => (bridge.networkPassphrase ? await bridge.networkPassphrase() : null),
    sign: async (txXdr, networkPassphrase) => {
      try {
        return await bridge.signTransaction(txXdr, networkPassphrase);
      } catch (e) {
        throw new WalletError(`The test wallet could not sign: ${e instanceof Error ? e.message : String(e)}`, "failed");
      }
    },
  };
}
