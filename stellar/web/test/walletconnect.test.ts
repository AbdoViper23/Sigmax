import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The WalletConnect adapter against a mocked `@walletconnect/sign-client`: no relay, no phone.
 * Checks the address and capabilities it reads from the session, the requests it sends, and that
 * every answer goes through the same signature checks as the other wallets.
 */

const user = Keypair.random();
const CHAIN = "stellar:testnet";

interface FakeSession {
  topic: string;
  expiry: number;
  namespaces: { stellar: { accounts: string[]; methods: string[] } };
}

const state = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  next: null as FakeSession | null,
  request: null as unknown as ReturnType<typeof vi.fn>,
  init: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@walletconnect/sign-client", () => {
  state.request = vi.fn();
  state.init = vi.fn(async () => ({
    session: { getAll: () => state.sessions },
    connect: async () => ({
      uri: "wc:pairing@2?relay-protocol=irn",
      approval: async () => {
        const s = state.next!;
        state.sessions.push(s);
        return s;
      },
    }),
    request: (...args: unknown[]) => state.request(...args),
    disconnect: vi.fn(async () => undefined),
    core: { relayer: {} },
  }));
  return { SignClient: { init: (...a: unknown[]) => state.init(...a) } };
});

function session(methods: string[], address = user.publicKey()): FakeSession {
  return { topic: `t-${Math.random()}`, expiry: Date.now() / 1000 + 3600, namespaces: { stellar: { accounts: [`${CHAIN}:${address}`], methods } } };
}

function signedTx(passphrase: string = Networks.TESTNET) {
  const tx = new TransactionBuilder(new Account(user.publicKey(), "1"), { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(Operation.manageData({ name: "wc", value: "x" }))
    .setTimeout(60)
    .build();
  const unsigned = tx.toXDR();
  tx.sign(user);
  return { unsigned, signed: tx.toXDR() };
}

async function load() {
  vi.resetModules();
  vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "test-project");
  vi.stubGlobal("window", { location: { origin: "http://localhost:5174" } });
  const wc = await import("../src/lib/wallet/walletconnect");
  const { walletInfo } = await import("../src/lib/wallet/catalog");
  return { wc, adapter: wc.walletConnectAdapter(walletInfo("walletconnect")!) };
}

beforeEach(() => {
  state.sessions = [];
  state.next = null;
});

describe("WalletConnect adapter", () => {
  it("connects: shows the pairing link, reads the address from the session, sends the app metadata", async () => {
    const { wc, adapter } = await load();
    const seen: (string | null)[] = [];
    wc.pairingStore.subscribe(() => seen.push(wc.pairingStore.get()));
    state.next = session(["stellar_signXDR", "stellar_signMessage"]);
    await expect(adapter.connect()).resolves.toBe(user.publicKey());
    expect(seen).toEqual(["wc:pairing@2?relay-protocol=irn", null]);
    expect(state.init).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "test-project",
        telemetryEnabled: false,
        metadata: expect.objectContaining({ name: "Sigmax", url: "http://localhost:5174", icons: ["http://localhost:5174/favicon.svg"] }),
      }),
    );
    expect(adapter.capabilities.signMessage).toBe("unverified");
  });

  it("knows a phone wallet without stellar_signMessage cannot open private views, and names one that can", async () => {
    const { adapter } = await load();
    state.next = session(["stellar_signXDR"]);
    await adapter.connect();
    expect(adapter.capabilities.signMessage).toBe("no");
    const err = await adapter.signMessage("Sigmax session", Networks.TESTNET, user.publicKey()).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "unsupported" });
    expect((err as Error).message).toMatch(/Varial \(formerly Freighter\)/);
    expect(state.request).not.toHaveBeenCalled();
  });

  it("refuses a session without a Stellar account on this network", async () => {
    const { adapter } = await load();
    state.next = { ...session(["stellar_signXDR"]), namespaces: { stellar: { accounts: [`stellar:pubnet:${user.publicKey()}`], methods: ["stellar_signXDR"] } } };
    await expect(adapter.connect()).rejects.toThrow(/did not share a Stellar Testnet account/);
  });

  it("signs a transaction on stellar:testnet and checks the envelope", async () => {
    const { adapter } = await load();
    state.next = session(["stellar_signXDR"]);
    await adapter.connect();
    const { unsigned, signed } = signedTx();
    state.request.mockResolvedValueOnce({ signedXDR: signed });
    await expect(adapter.signTransaction(unsigned, Networks.TESTNET, user.publicKey())).resolves.toBe(signed);
    expect(state.request).toHaveBeenCalledWith(expect.objectContaining({ chainId: CHAIN, request: { method: "stellar_signXDR", params: { xdr: unsigned } } }));

    state.request.mockResolvedValueOnce({ signedXDR: signedTx(Networks.PUBLIC).signed });
    await expect(adapter.signTransaction(unsigned, Networks.TESTNET, user.publicKey())).rejects.toMatchObject({ code: "wrong-network" });

    state.request.mockRejectedValueOnce(new Error("User rejected the request"));
    await expect(adapter.signTransaction(unsigned, Networks.TESTNET, user.publicKey())).rejects.toMatchObject({ code: "rejected" });
  });

  it("signs a message (SEP-53) and checks it", async () => {
    const { adapter } = await load();
    state.next = session(["stellar_signXDR", "stellar_signMessage"]);
    await adapter.connect();
    const message = "Sigmax session\nAddress: x";
    const sig = Buffer.from(user.signMessage(message)).toString("base64");
    state.request.mockResolvedValueOnce({ signature: sig, signerAddress: user.publicKey() });
    await expect(adapter.signMessage(message, Networks.TESTNET, user.publicKey())).resolves.toBe(sig);
    expect(state.request).toHaveBeenCalledWith(expect.objectContaining({ request: { method: "stellar_signMessage", params: { message } } }));

    state.request.mockResolvedValueOnce({ signature: Buffer.from(user.sign(Buffer.from(message))).toString("base64") });
    await expect(adapter.signMessage(message, Networks.TESTNET, user.publicKey())).rejects.toMatchObject({ code: "unsupported" });
  });

  it("restores only an address that still has a live session", async () => {
    const { adapter } = await load();
    expect(await adapter.restore(null)).toBeNull();
    expect(await adapter.restore(user.publicKey())).toBeNull();
    state.sessions.push(session(["stellar_signXDR"]));
    expect(await adapter.restore(user.publicKey())).toBe(user.publicKey());
    expect(await adapter.networkPassphrase()).toBeNull();
  });
});
