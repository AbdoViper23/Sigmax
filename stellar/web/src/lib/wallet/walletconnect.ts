/**
 * WalletConnect v2 for phone wallets, as a `WalletAdapter`. Loaded only when the build has
 * `VITE_WALLETCONNECT_PROJECT_ID` (a Reown project ID) and the user picks WalletConnect.
 *
 * Built on `@walletconnect/sign-client`, the client the Stellar Wallets Kit's own WalletConnect
 * module uses, with the same Stellar namespace and methods (`stellar_signXDR`,
 * `stellar_signMessage`). The kit's module also opens Reown AppKit as its QR modal; Sigmax shows
 * the QR code in its own picker instead: AppKit adds an EVM-oriented UI and a dependency tree with
 * a known advisory, and its styles are not ours to check under the production CSP.
 *
 * Network: the build's CSP allows the relay and Verify origins only when the project ID is set
 * (vite.config.ts). Telemetry to pulse.walletconnect.org is off.
 */

import { SignClient } from "@walletconnect/sign-client";

import { IS_TESTNET } from "@/lib/deployment";

import { WalletError, type WalletAdapter, type WalletCapabilities } from "./adapter";
import { messageSignerNames, type WalletInfo } from "./catalog";
import { checkedSignature, checkedTransaction } from "./signature";

type Client = Awaited<ReturnType<typeof SignClient.init>>;

export const WC_CHAIN = IS_TESTNET ? "stellar:testnet" : "stellar:pubnet";
const SIGN_XDR = "stellar_signXDR";
const SIGN_MESSAGE = "stellar_signMessage";
const START_TIMEOUT_MS = 15_000;

/** The Reown project ID of this build, or null (WalletConnect then is not offered). */
export function walletConnectProjectId(): string | null {
  return import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() || null;
}

// -- the pairing link the picker shows as a QR code ----------------------------------------------

let pairing: string | null = null;
const listeners = new Set<() => void>();
function setPairing(uri: string | null) {
  pairing = uri;
  listeners.forEach((l) => l());
}
/** For `useSyncExternalStore`: the `wc:` link waiting to be scanned, or null. */
export const pairingStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  get: () => pairing,
};

let cancelPending: (() => void) | null = null;
/** The user closed the QR code: stop waiting (the proposal simply expires on the relay). */
export function cancelPairing() {
  cancelPending?.();
}

// -- the client -------------------------------------------------------------------------------------

let client: Promise<Client> | null = null;
function getClient(): Promise<Client> {
  const projectId = walletConnectProjectId();
  if (!projectId) return Promise.reject(new WalletError("WalletConnect is not set up in this build.", "unavailable"));
  client ??= SignClient.init({
    projectId,
    telemetryEnabled: false,
    metadata: {
      name: "Sigmax",
      description: "Confidential, spot-only copy trading on Stellar.",
      url: window.location.origin,
      icons: [`${window.location.origin}/favicon.svg`],
    },
  }).catch((e: unknown) => {
    client = null;
    throw new WalletError(`WalletConnect did not start: ${e instanceof Error ? e.message : String(e)}`, "unavailable");
  });
  return client;
}

/** Close the relay socket and forget the client (it keeps retrying a relay that refuses it). */
function stopClient() {
  const stopping = client;
  client = null;
  void stopping
    ?.then((c) => (c.core.relayer as { transportClose?: () => Promise<void> }).transportClose?.())
    .catch(() => undefined);
}

/** The live session holding `address` on this build's chain, or null. */
function sessionFor(c: Client, address: string) {
  const account = `${WC_CHAIN}:${address}`;
  const now = Date.now() / 1000;
  return c.session.getAll().find((s) => s.expiry > now && s.namespaces.stellar?.accounts.includes(account)) ?? null;
}

function rejected(e: unknown): boolean {
  const m = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
  return /reject|declin|denied|cancel/i.test(m);
}

export function walletConnectAdapter(info: WalletInfo): WalletAdapter {
  let topic: string | null = null;
  let canSignMessages = true;

  const capabilities = (): WalletCapabilities => ({ ...info.capabilities, signMessage: canSignMessages ? info.capabilities.signMessage : "no" });

  const use = async (address: string) => {
    const c = await getClient();
    const s = sessionFor(c, address);
    if (!s) throw new WalletError("The WalletConnect session ended. Disconnect, then connect your phone wallet again.", "failed");
    topic = s.topic;
    canSignMessages = s.namespaces.stellar?.methods.includes(SIGN_MESSAGE) ?? false;
    return { c, topic: s.topic };
  };

  return {
    id: "walletconnect",
    get capabilities() {
      return capabilities();
    },

    async restore(remembered) {
      if (!remembered) return null;
      try {
        await use(remembered);
        return remembered;
      } catch {
        return null;
      }
    },

    async connect() {
      // A project ID the relay does not know (or a blocked network) never yields a pairing link:
      // say so after a while instead of waiting forever.
      const started = (async () => {
        const c = await getClient();
        return { c, ...(await c.connect({ optionalNamespaces: { stellar: { chains: [WC_CHAIN], methods: [SIGN_XDR, SIGN_MESSAGE], events: [] } } })) };
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const { c, uri, approval } = await Promise.race([
        started,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new WalletError("WalletConnect did not answer. Check your connection; if it persists, this site's WalletConnect project is not set up.", "unavailable"));
            stopClient();
          }, START_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
      if (uri) setPairing(uri);
      try {
        const session = await new Promise<Awaited<ReturnType<typeof approval>>>((resolve, reject) => {
          cancelPending = () => reject(new WalletError("You closed the QR code. Nothing was connected.", "rejected"));
          approval().then(resolve, reject);
        });
        const account = session.namespaces.stellar?.accounts.find((a) => a.startsWith(`${WC_CHAIN}:`));
        if (!account) {
          await c.disconnect({ topic: session.topic, reason: { code: 6000, message: "No Stellar account on this network" } }).catch(() => undefined);
          throw new WalletError(`The phone wallet did not share a Stellar ${IS_TESTNET ? "Testnet" : "Mainnet"} account. Pick one that supports it.`, "failed");
        }
        topic = session.topic;
        canSignMessages = session.namespaces.stellar?.methods.includes(SIGN_MESSAGE) ?? false;
        return account.split(":")[2]!;
      } catch (e) {
        if (e instanceof WalletError) throw e;
        throw rejected(e) ? new WalletError("You declined in your phone wallet. Nothing was connected.", "rejected") : new WalletError(`WalletConnect did not connect: ${e instanceof Error ? e.message : String(e)}`, "failed");
      } finally {
        cancelPending = null;
        setPairing(null);
      }
    },

    // WalletConnect does not report the wallet's network; the session is bound to WC_CHAIN.
    networkPassphrase: async () => null,

    async signTransaction(txXdr, networkPassphrase, address) {
      const { c, topic: t } = await use(address);
      let res: { signedXDR?: string };
      try {
        res = await c.request<{ signedXDR?: string }>({ topic: t, chainId: WC_CHAIN, request: { method: SIGN_XDR, params: { xdr: txXdr } } });
      } catch (e) {
        throw rejected(e) ? new WalletError("You declined in your phone wallet. Nothing was signed.", "rejected") : new WalletError(`Your phone wallet could not sign: ${e instanceof Error ? e.message : String(e)}`, "failed");
      }
      return checkedTransaction(res.signedXDR, networkPassphrase, address, "Your phone wallet");
    },

    async signMessage(message, _networkPassphrase, address) {
      const { c, topic: t } = await use(address);
      if (!canSignMessages) throw new WalletError(`Your phone wallet does not offer message signing over WalletConnect, so it cannot open private views. Your funds and trades are not affected. To open them, connect the same account with ${messageSignerNames()}.`, "unsupported");
      let res: { signature?: unknown; signedMessage?: unknown; signerAddress?: string };
      try {
        res = await c.request({ topic: t, chainId: WC_CHAIN, request: { method: SIGN_MESSAGE, params: { message } } });
      } catch (e) {
        throw rejected(e) ? new WalletError("You declined in your phone wallet. Nothing was signed.", "rejected") : new WalletError(`Your phone wallet could not sign: ${e instanceof Error ? e.message : String(e)}`, "failed");
      }
      if (res.signerAddress && res.signerAddress !== address) throw new WalletError("Your phone wallet signed with another account. Switch it to the connected account, then try again.", "failed");
      try {
        return checkedSignature(res.signature ?? res.signedMessage, message, address);
      } catch {
        throw new WalletError(`Your phone wallet signed, but not as a Stellar signed message (SEP-53) that Sigmax can check, so private views cannot open with it. Your funds and trades are not affected. To open them, connect the same account with ${messageSignerNames()}.`, "unsupported");
      }
    },

    async disconnect() {
      if (!topic) return;
      const c = await getClient().catch(() => null);
      await c?.disconnect({ topic, reason: { code: 6000, message: "User disconnected" } }).catch(() => undefined);
      topic = null;
    },
  };
}
