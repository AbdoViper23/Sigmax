import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { WalletError } from "../src/lib/wallet/adapter";
import { canConnect, messageSignerNames, pickerEntries, walletInfo, walletName, WALLETS } from "../src/lib/wallet/catalog";
import { kitAdapter, kitErrorMessage, toWalletError, type KitModule } from "../src/lib/wallet/kit";
import { lobstrNeedsReconnect } from "../src/lib/wallet/lobstr";
import { checkedTransaction } from "../src/lib/wallet/signature";

const user = Keypair.random();
const other = Keypair.random();
const TESTNET = Networks.TESTNET;

function unsignedTx(source = user.publicKey()) {
  return new TransactionBuilder(new Account(source, "1"), { fee: BASE_FEE, networkPassphrase: TESTNET })
    .addOperation(Operation.manageData({ name: "sigmax-unit", value: "x" }))
    .setTimeout(60)
    .build();
}

/** The envelope signed by `kp` for `passphrase` (the wallet's view of the network). */
function signedFor(passphrase: string, kp = user): string {
  const tx = TransactionBuilder.fromXDR(unsignedTx().toXDR(), passphrase);
  tx.sign(kp);
  return tx.toXDR();
}

const sep53 = (kp: Keypair, message: string) => Buffer.from(kp.signMessage(message)).toString("base64");

/** A kit module double: every method a mock, overridable. */
type Fake = KitModule & Record<"isAvailable" | "getAddress" | "signTransaction" | "signMessage" | "getNetwork", ReturnType<typeof vi.fn>>;
function fakeModule(over: Partial<KitModule> = {}): Fake {
  return {
    isAvailable: vi.fn(async () => true),
    getAddress: vi.fn(async () => ({ address: user.publicKey() })),
    signTransaction: vi.fn(async () => ({ signedTxXdr: signedFor(TESTNET) })),
    signMessage: vi.fn(async (m: string) => ({ signedMessage: sep53(user, m), signerAddress: user.publicKey() })),
    getNetwork: vi.fn(async () => ({ network: "TESTNET", networkPassphrase: TESTNET })),
    ...over,
  } as Fake;
}

const varial = walletInfo("varial")!;
const lobstr = walletInfo("lobstr")!;
const albedo = walletInfo("albedo")!;

describe("wallet catalog", () => {
  it("names every wallet for sentences, with a fallback", () => {
    expect(walletName("varial")).toBe("Varial");
    expect(walletName("lobstr")).toBe("LOBSTR");
    expect(walletName("xbull")).toBe("xBull");
    expect(walletName("albedo")).toBe("Albedo");
    expect(walletName("hana")).toBe("Hana");
    expect(walletName("walletconnect")).toBe("WalletConnect");
    expect(walletName("test")).toBe("the test wallet");
    expect(walletName(null)).toBe("your wallet");
    expect(walletName(null, "it")).toBe("it");
  });

  it("self-hosts every icon (no image origin in the CSP)", () => {
    for (const w of WALLETS) expect(w.icon).toMatch(/^\/wallets\/[a-z]+\.png$/);
  });

  it("names only confirmed message signers as the ones that can open private views", () => {
    expect(messageSignerNames()).toBe("Varial (formerly Freighter)");
    expect(albedo.capabilities.signMessage).toBe("no");
  });
});

describe("pickerEntries", () => {
  const ids = (e: ReturnType<typeof pickerEntries>) => e.map((x) => x.info.id);

  it("lists WalletConnect only when the build has a project ID", () => {
    expect(ids(pickerEntries({}, { walletConnect: false }))).not.toContain("walletconnect");
    expect(ids(pickerEntries({}, { walletConnect: true }))).toContain("walletconnect");
  });

  it("marks extensions checking, detected or missing, and web wallets ready", () => {
    const e = pickerEntries({ varial: true, lobstr: false }, { walletConnect: true });
    const by = Object.fromEntries(e.map((x) => [x.info.id, x.availability]));
    expect(by).toMatchObject({ varial: "detected", lobstr: "missing", hana: "checking", albedo: "ready", xbull: "ready", walletconnect: "ready" });
    // xBull's extension, when found, ranks as detected.
    expect(pickerEntries({ xbull: true }, { walletConnect: false }).find((x) => x.info.id === "xbull")!.availability).toBe("detected");
  });

  it("orders last used, then detected, then nothing-to-install, then missing; stable within a rank", () => {
    const e = pickerEntries({ varial: false, lobstr: true, hana: false }, { walletConnect: true, lastUsed: "albedo" });
    expect(ids(e)).toEqual(["albedo", "lobstr", "xbull", "walletconnect", "varial", "hana"]);
    expect(e[0]!.lastUsed).toBe(true);
  });

  it("offers a missing extension's install link instead of a connect", () => {
    const e = pickerEntries({ varial: false }, { walletConnect: false });
    expect(canConnect(e.find((x) => x.info.id === "varial")!)).toBe(false);
    expect(canConnect(e.find((x) => x.info.id === "albedo")!)).toBe(true);
  });
});

describe("kitAdapter: connect and restore", () => {
  it("restores Varial silently (skipRequestAccess), never prompting", async () => {
    const m = fakeModule();
    const a = kitAdapter(varial, m, { silentAddress: true });
    expect(await a.restore(null)).toBe(user.publicKey());
    expect(m.getAddress).toHaveBeenCalledWith({ skipRequestAccess: true });
    m.getAddress.mockRejectedValueOnce({ code: -3, message: "not allowed" });
    expect(await a.restore(null)).toBeNull();
  });

  it("restores a wallet without a silent read from the remembered address, without calling it", async () => {
    const m = fakeModule();
    const a = kitAdapter(lobstr, m);
    expect(await a.restore(user.publicKey())).toBe(user.publicKey());
    expect(await a.restore(null)).toBeNull();
    expect(m.getAddress).not.toHaveBeenCalled();
    m.isAvailable.mockResolvedValue(false);
    expect(await a.restore(user.publicKey())).toBeNull();
  });

  it("counts a wallet that does not answer in time as absent", async () => {
    const m = fakeModule({ isAvailable: () => new Promise<boolean>(() => undefined) });
    const a = kitAdapter(lobstr, m, { availabilityTimeoutMs: 20 });
    expect(await a.restore(user.publicKey())).toBeNull();
    await expect(a.connect()).rejects.toMatchObject({ code: "unavailable" });
  });

  it("says a missing extension is not installed, and a refusal is a refusal", async () => {
    await expect(kitAdapter(lobstr, fakeModule({ isAvailable: async () => false })).connect()).rejects.toThrow(/LOBSTR was not found in this browser/);
    const refused = kitAdapter(varial, fakeModule({ getAddress: async () => Promise.reject({ code: -4, message: "The user rejected this request." }) }));
    await expect(refused.connect()).rejects.toMatchObject({ code: "rejected" });
    const declined = kitAdapter(lobstr, fakeModule({ getAddress: async () => Promise.reject(new Error("User declined access")) }));
    await expect(declined.connect()).rejects.toMatchObject({ code: "rejected" });
  });

  it("reads the network only from wallets that report it", async () => {
    const reported = fakeModule();
    expect(await kitAdapter(varial, reported).networkPassphrase()).toBe(TESTNET);
    const silent = fakeModule();
    expect(await kitAdapter(lobstr, silent).networkPassphrase()).toBeNull();
    expect(silent.getNetwork).not.toHaveBeenCalled();
  });
});

describe("kitAdapter: transactions", () => {
  it("passes a Testnet signature of the connected account", async () => {
    const m = fakeModule();
    const a = kitAdapter(varial, m);
    const xdr = unsignedTx().toXDR();
    await expect(a.signTransaction(xdr, TESTNET, user.publicKey())).resolves.toBe(signedFor(TESTNET));
    expect(m.signTransaction).toHaveBeenCalledWith(xdr, { networkPassphrase: TESTNET, address: user.publicKey() });
  });

  it("refuses a Mainnet signature before it reaches the network, naming the wallet", async () => {
    const a = kitAdapter(lobstr, fakeModule({ signTransaction: async () => ({ signedTxXdr: signedFor(Networks.PUBLIC) }) }));
    const err = await a.signTransaction(unsignedTx().toXDR(), TESTNET, user.publicKey()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletError);
    expect(err).toMatchObject({ code: "wrong-network" });
    expect((err as Error).message).toMatch(/LOBSTR signed this transaction for Stellar Mainnet, but Sigmax runs on Testnet/);
  });

  it("refuses a signature of another account, or none", async () => {
    const wrong = kitAdapter(varial, fakeModule({ signTransaction: async () => ({ signedTxXdr: signedFor(TESTNET, other) }) }));
    await expect(wrong.signTransaction(unsignedTx().toXDR(), TESTNET, user.publicKey())).rejects.toThrow(/did not sign with the connected account/);
    const none = kitAdapter(varial, fakeModule({ signTransaction: async () => ({ signedTxXdr: unsignedTx().toXDR() }) }));
    await expect(none.signTransaction(unsignedTx().toXDR(), TESTNET, user.publicKey())).rejects.toMatchObject({ code: "failed" });
  });

  it("connects LOBSTR again in a new tab (lost connection), checks the account, and retries once", async () => {
    const m = fakeModule();
    m.signTransaction.mockRejectedValueOnce(new Error("The connection key is missing"));
    const a = kitAdapter(lobstr, m, { reconnectOn: lobstrNeedsReconnect });
    await expect(a.signTransaction(unsignedTx().toXDR(), TESTNET, user.publicKey())).resolves.toBeTypeOf("string");
    expect(m.getAddress).toHaveBeenCalledTimes(1);
    expect(m.signTransaction).toHaveBeenCalledTimes(2);

    const moved = fakeModule({ getAddress: async () => ({ address: other.publicKey() }) });
    moved.signTransaction.mockRejectedValueOnce(new Error("Reconnect the wallet to continue"));
    await expect(kitAdapter(lobstr, moved, { reconnectOn: lobstrNeedsReconnect }).signTransaction(unsignedTx().toXDR(), TESTNET, user.publicKey())).rejects.toThrow(
      /now on another account/,
    );
  });
});

describe("kitAdapter: messages (SEP-53)", () => {
  const message = "Sigmax session\nAddress: x";

  it("returns a checked SEP-53 signature as base64", async () => {
    const a = kitAdapter(varial, fakeModule());
    const sig = await a.signMessage(message, TESTNET, user.publicKey());
    expect(Buffer.from(sig, "base64")).toHaveLength(64);
    expect(user.verifyMessage(message, Buffer.from(sig, "base64"))).toBe(true);
  });

  it("is deterministic, so the notebook key is the same on every signature", async () => {
    const a = kitAdapter(varial, fakeModule());
    expect(await a.signMessage(message, TESTNET, user.publicKey())).toBe(await a.signMessage(message, TESTNET, user.publicKey()));
  });

  it("says plainly that a wallet without message signing cannot open private views, without asking it", async () => {
    const m = fakeModule();
    const err = await kitAdapter(albedo, m)
      .signMessage(message, TESTNET, user.publicKey())
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "unsupported" });
    expect((err as Error).message).toMatch(/Albedo cannot sign messages/);
    expect((err as Error).message).toMatch(/connect the same account with Varial \(formerly Freighter\)/);
    expect(m.signMessage).not.toHaveBeenCalled();
  });

  it("turns an unverifiable signature from an unconfirmed wallet into a plain 'not SEP-53' message", async () => {
    // A wallet that signs the raw message instead of the SEP-53 hash.
    const raw = fakeModule({ signMessage: async (m: string) => ({ signedMessage: Buffer.from(user.sign(Buffer.from(m))).toString("base64") }) });
    const err = await kitAdapter(lobstr, raw)
      .signMessage(message, TESTNET, user.publicKey())
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "unsupported" });
    expect((err as Error).message).toMatch(/LOBSTR signed, but not as a Stellar signed message \(SEP-53\)/);
    expect((err as Error).message).toMatch(/connect the same account with Varial \(formerly Freighter\)/);
  });

  it("refuses a signature from another account", async () => {
    const a = kitAdapter(lobstr, fakeModule({ signMessage: async (m: string) => ({ signedMessage: sep53(other, m), signerAddress: other.publicKey() }) }));
    await expect(a.signMessage(message, TESTNET, user.publicKey())).rejects.toThrow(/another account/);
  });

  it("accepts hex signatures (some wallets answer hex)", async () => {
    const a = kitAdapter(lobstr, fakeModule({ signMessage: async (m: string) => ({ signedMessage: Buffer.from(user.signMessage(m)).toString("hex") }) }));
    await expect(a.signMessage(message, TESTNET, user.publicKey())).resolves.toBe(sep53(user, message));
  });
});

describe("kit errors", () => {
  it("reads kit error shapes", () => {
    expect(kitErrorMessage({ code: -3, message: "x" })).toBe("x");
    expect(kitErrorMessage({ error: { message: "y" } })).toBe("y");
    expect(kitErrorMessage("z")).toBe("z");
    expect(kitErrorMessage(42)).toBe("");
  });

  it("maps refusals and timeouts to plain sentences", () => {
    expect(toWalletError("Request rejected from the wallet", "xBull", "sign")).toMatchObject({ code: "rejected" });
    expect(toWalletError(new Error("Signing request timed out"), "LOBSTR", "sign").message).toMatch(/LOBSTR did not answer in time/);
    expect(toWalletError({ code: -1, message: "boom" }, "Hana", "sign the message").message).toBe("Hana could not sign the message: boom");
  });

  it("recognises LOBSTR's lost-connection errors only", () => {
    expect(lobstrNeedsReconnect(new Error("The connection key is missing"))).toBe(true);
    expect(lobstrNeedsReconnect(new Error("Reconnect the wallet to continue"))).toBe(true);
    expect(lobstrNeedsReconnect(new Error("User declined access"))).toBe(false);
  });

  it("checkedTransaction reads a garbled envelope as a plain failure", () => {
    expect(() => checkedTransaction("not xdr", TESTNET, user.publicKey(), "xBull")).toThrow(/xBull returned a transaction Sigmax cannot read/);
    expect(() => checkedTransaction(undefined, TESTNET, user.publicKey(), "xBull")).toThrow(/returned no signed transaction/);
  });
});
