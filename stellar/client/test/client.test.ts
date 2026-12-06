import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { secp256k1 } from "@noble/curves/secp256k1";
import { sha256 } from "@noble/hashes/sha256";
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  authPayload,
  Chain,
  ChainError,
  eciesDecrypt,
  eciesEncrypt,
  encodeSignal,
  mapKeys,
  MAX_SLIPPAGE_BPS,
  parseDeployment,
  pendingAdminFromScVal,
  pendingDefaultsFromScVal,
  pendingKeysFromScVal,
  pendingUpgradeFromScVal,
  policyFromScVal,
  policyToScVal,
  prepareSignal,
  signalCommitment,
  signalRecordFromScVal,
  structToScVal,
  swapInvocation,
  swapMessage,
  swapProofToScVal,
  TESTNET_PASSPHRASE,
  vaultConfigToScVal,
  verifyVault,
  type Deployment,
  type Policy,
  type SwapPlan,
} from "../src/index.js";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (s: string) => new Uint8Array(Buffer.from(s.replace(/^0x/, ""), "hex"));

const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const POOL = "CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD";
const VAULT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const LEADER = "GCJRIDGV4EFTNEDBF4VRJLLA66LSJ5KYLGAK5E5HIODF6MZRYEAJI44X";
const OTHER_LEADER = "GBXGQJWVLWOYHFLVTKWV5FGHA3LNYY2JQKM7OAJAUEQFU6LPCSEFVXON";

describe("ECIES (go-ethereum compatible)", () => {
  it("decrypts the go-ethereum vector the Rust enclave also decrypts", () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL("./fixtures/geth-ecies-vector.json", import.meta.url)), "utf-8"),
    ) as { privateKey: string; ciphertext: string; expectedPlaintext: string };
    expect(hex(eciesDecrypt(unhex(v.privateKey), unhex(v.ciphertext)))).toBe(v.expectedPlaintext.slice(2));
  });

  it("round-trips", () => {
    const priv = secp256k1.utils.randomPrivateKey();
    const msg = new TextEncoder().encode("the strategy stays secret");
    expect(eciesDecrypt(priv, eciesEncrypt(secp256k1.getPublicKey(priv, false), msg))).toEqual(msg);
  });
});

describe("signal format", () => {
  const base = { kind: "entry" as const, leader: LEADER, base: "XLM", quote: "USDC", sizeBps: 2500 };

  it("serializes in the field order the enclave expects", () => {
    const json = encodeSignal({ ...base, takeProfit: "0.16", stopLoss: "0.12", salt: "ab".repeat(32), ts: 1795060000 });
    expect(json).toBe(
      `{"v":1,"kind":"entry","leader":"${LEADER}","base":"XLM","quote":"USDC","size_bps":2500,"take_profit":"0.16","stop_loss":"0.12","salt":"${"ab".repeat(32)}","ts":1795060000}`,
    );
  });

  it("commits to the sealed bytes, bound to the leader, and only the enclave key opens them", () => {
    const priv = secp256k1.utils.randomPrivateKey();
    const prepared = prepareSignal({ ...base, salt: "cd".repeat(32), ts: 1 }, secp256k1.getPublicKey(priv, false));
    const ciphertext = unhex(prepared.ciphertextHex);
    const opened = eciesDecrypt(priv, ciphertext);

    expect(prepared.inner).toEqual(sha256(opened));
    expect(prepared.innerHex).toBe(hex(sha256(opened)));
    expect(prepared.ciphertextHash).toEqual(sha256(ciphertext));
    expect(prepared.ciphertextHashHex).toBe(hex(sha256(ciphertext)));
    expect(prepared.commitment).toEqual(signalCommitment(LEADER, sha256(opened)));
    expect(prepared.commitmentHex).toBe(hex(prepared.commitment));
    expect(JSON.parse(new TextDecoder().decode(opened)).size_bps).toBe(2500);
  });

  it("gives every signal a fresh salt by default", () => {
    expect(encodeSignal({ ...base, ts: 1 })).not.toBe(encodeSignal({ ...base, ts: 1 }));
  });

  it("rejects what the enclave would reject", () => {
    expect(() => encodeSignal({ ...base, sizeBps: 0 })).toThrow(/sizeBps/);
    expect(() => encodeSignal({ ...base, base: "xlm" })).toThrow(/ticker/);
    expect(() => encodeSignal({ ...base, quote: "XLM" })).toThrow(/different/);
    expect(() => encodeSignal({ ...base, leader: "GBAD" })).toThrow(/leader/);
    expect(() => encodeSignal({ ...base, kind: "close" })).toThrow(/entryRef/);
    expect(() => encodeSignal({ ...base, takeProfit: "-1" })).toThrow(/takeProfit/);
  });
});

/** The shared known-answer vectors of spec §1, also asserted by the contracts and the enclave. */
describe("leader-bound commitment", () => {
  const inner = new Uint8Array(32).fill(0x11);
  const vectors = [
    {
      leader: LEADER,
      xdr: "00000012000000000000000093140cd5e10b3690612f2b14ad60f79724f5585980ae93a743865f3331c10094",
      commitment: "ad7e3ef453f5e1eae80b44a506f0f85e551d5d0f86b2583ff351e9f9c60feae3",
    },
    {
      leader: OTHER_LEADER,
      xdr: "0000001200000000000000006e6826d55d9d8395759aad5e94c706d6dc63498299f70120a1205a796f14885a",
      commitment: "bd13f4bf2cf50b74d03bb7f0242b1343629d199a2a84a12f0fe8b5e7f5010c2d",
    },
  ];

  it.each(vectors)("matches the known answer for $leader", ({ leader, xdr: leaderXdr, commitment }) => {
    expect(new Address(leader).toScVal().toXDR("hex")).toBe(leaderXdr);
    expect(hex(signalCommitment(leader, inner))).toBe(commitment);
  });

  it("refuses an inner hash of the wrong length", () => {
    expect(() => signalCommitment(LEADER, new Uint8Array(31))).toThrow(/32 bytes/);
  });
});

const POLICY: Policy = {
  leader: LEADER,
  assets: [
    { token: USDC, symbol: "USDC", decimals: 7 },
    { token: XLM, symbol: "XLM", decimals: 7 },
  ],
  venues: [{ pool: POOL, tokens: [USDC, XLM] }],
  fundingAsset: USDC,
  maxTradeBps: 5000,
  maxTradeUsd: 1_000n * 10_000_000n,
  maxDailyUsd: 3_000n * 10_000_000n,
  maxDailyTrades: 5,
  maxSlippageBps: 250,
  maxSignalAgeSecs: 3600n,
  maxOracleAgeSecs: 900n,
  expiresAt: 1_800_000_000n,
};

describe("contract encoding", () => {
  it("encodes a policy as a sorted symbol-keyed map and decodes it back", () => {
    const v = policyToScVal(POLICY);
    const keys = mapKeys(v);
    expect(keys).toEqual([...keys].sort());
    expect(keys).toContain("max_slippage_bps");
    expect(keys.indexOf("funding_asset")).toBe(keys.indexOf("expires_at") + 1);
    expect(scValToNative(v).funding_asset).toBe(USDC);
    expect(policyFromScVal(xdr.ScVal.fromXDR(v.toXDR()))).toEqual(POLICY);
  });

  it("refuses to decode a policy without a funding asset (a v1 vault)", () => {
    const v2 = policyToScVal(POLICY);
    if (v2.type !== "scvMap") throw new Error("not a map");
    const v1 = xdr.ScVal.scvMap(v2.map!.filter((e) => scValToNative(e.key) !== "funding_asset"));
    expect(mapKeys(v1)).toHaveLength(mapKeys(v2).length - 1);
    expect(() => policyFromScVal(v1)).toThrow(/funding_asset/);
  });

  it("caps slippage at 5%", () => {
    expect(MAX_SLIPPAGE_BPS).toBe(500);
  });

  it("decodes a signal record with its ciphertext hash as lowercase hex", () => {
    const record = structToScVal({
      leader: new Address(LEADER).toScVal(),
      seq: xdr.ScVal.scvU32(3),
      ledger: xdr.ScVal.scvU32(77),
      timestamp: nativeToScVal(1_700_000_000n, { type: "u64" }),
      ciphertext_hash: xdr.ScVal.scvBytes(Buffer.alloc(32, 0xab)),
    });
    expect(signalRecordFromScVal(xdr.ScVal.fromXDR(record.toXDR()))).toEqual({
      leader: LEADER,
      seq: 3,
      ledger: 77,
      timestamp: 1_700_000_000n,
      ciphertextHash: "ab".repeat(32),
    });
    expect(signalRecordFromScVal(xdr.ScVal.scvVoid())).toBeNull();
  });

  it("decodes governance proposals, and None as null", () => {
    const at = nativeToScVal(1_800_000_060n, { type: "u64" });
    const bytes = (n: number, len: number) => xdr.ScVal.scvBytes(Buffer.alloc(len, n));
    const config = { enclaveRegistry: VAULT, signalRegistry: POOL, oracle: USDC };

    expect(pendingAdminFromScVal(structToScVal({ admin: new Address(LEADER).toScVal(), effective_at: at }))).toEqual({
      admin: LEADER,
      effectiveAt: 1_800_000_060n,
    });
    expect(pendingUpgradeFromScVal(structToScVal({ wasm_hash: bytes(0xcd, 32), effective_at: at }))).toEqual({
      wasmHash: "cd".repeat(32),
      effectiveAt: 1_800_000_060n,
    });
    expect(pendingKeysFromScVal(structToScVal({ signing_key: bytes(1, 32), encryption_key: bytes(4, 65), effective_at: at }))).toEqual({
      signingKey: "01".repeat(32),
      encryptionKey: "04".repeat(65),
      effectiveAt: 1_800_000_060n,
    });
    expect(
      pendingDefaultsFromScVal(structToScVal({ vault_wasm: bytes(0xef, 32), config: vaultConfigToScVal(config), effective_at: at })),
    ).toEqual({ vaultWasm: "ef".repeat(32), config, effectiveAt: 1_800_000_060n });
    for (const decode of [pendingAdminFromScVal, pendingUpgradeFromScVal, pendingKeysFromScVal, pendingDefaultsFromScVal]) {
      expect(decode(xdr.ScVal.scvVoid())).toBeNull();
    }
  });

  it("encodes a swap proof the way the vault's SwapProof decodes", () => {
    const v = swapProofToScVal({ signal: new Uint8Array(32).fill(1), expiresAtLedger: 99, signature: new Uint8Array(64).fill(2) });
    expect(mapKeys(v)).toEqual(["expires_at_ledger", "signal", "signature"]);
    expect(scValToNative(v).expires_at_ledger).toBe(99);
  });
});

describe("deployment", () => {
  const base = {
    network: "testnet",
    rpcUrl: "http://rpc.invalid",
    networkPassphrase: TESTNET_PASSPHRASE,
    admin: LEADER,
    contracts: { signalRegistry: POOL, enclaveRegistry: VAULT, vaultFactory: USDC },
    wasm: { vault: "aa".repeat(32) },
    oracle: XLM,
    assets: {},
    venues: [],
  };
  const deployment: Deployment = parseDeployment(base);
  const config = { enclaveRegistry: VAULT, signalRegistry: POOL, oracle: XLM };

  it("accepts an optional whole-number timelock", () => {
    expect(parseDeployment({ ...base, timelockSecs: 60 }).timelockSecs).toBe(60);
    expect(deployment.timelockSecs).toBeUndefined();
    expect(() => parseDeployment({ ...base, timelockSecs: -1 })).toThrow(/timelockSecs/);
    expect(() => parseDeployment({ ...base, timelockSecs: "60" })).toThrow(/timelockSecs/);
  });

  it("verifies a vault's registries, oracle and code against the deployment file", () => {
    expect(verifyVault({ config, wasmHash: "aa".repeat(32) }, deployment)).toEqual({ ok: true });
    expect(verifyVault({ config: { ...config, signalRegistry: USDC }, wasmHash: "aa".repeat(32) }, deployment)).toEqual({
      ok: false,
      reason: "vault is bound to other registries",
    });
    expect(verifyVault({ config: { ...config, oracle: USDC }, wasmHash: "aa".repeat(32) }, deployment)).toEqual({
      ok: false,
      reason: "vault is bound to another oracle",
    });
    expect(verifyVault({ config, wasmHash: "bb".repeat(32) }, deployment)).toMatchObject({ ok: false, reason: /other than the deployed vault Wasm/ });
    expect(verifyVault({ config, wasmHash: null }, deployment)).toMatchObject({ ok: false });
    expect(verifyVault({ config, wasmHash: "aa".repeat(32) }, { ...deployment, wasm: undefined })).toEqual({
      ok: false,
      reason: "the deployment file names no vault Wasm hash",
    });
  });
});

describe("chain helpers", () => {
  const deployment = parseDeployment({
    network: "testnet",
    rpcUrl: "http://rpc.invalid",
    networkPassphrase: TESTNET_PASSPHRASE,
    admin: LEADER,
    contracts: { signalRegistry: POOL, enclaveRegistry: VAULT, vaultFactory: USDC },
    oracle: XLM,
    assets: {},
    venues: [],
  });
  const sign = async (x: string) => x;
  /** A chain whose submissions are recorded and answered with `returnValue`, and whose reads answer `readValue`. */
  const stubbed = (returnValue?: xdr.ScVal, readValue: xdr.ScVal = xdr.ScVal.scvVoid()) => {
    const chain = new Chain(deployment);
    const invoke = vi.spyOn(chain, "invoke").mockResolvedValue({ hash: "tx", returnValue });
    const read = vi.spyOn(chain, "read").mockResolvedValue(readValue);
    const calls = () => invoke.mock.calls.map(([source, , contract, method, args]) => [source, contract, method, (args ?? []).map((a) => scValToNative(a))]);
    return { chain, read, calls };
  };

  it("commits (leader, inner, ciphertext_hash) and checks the commitment the registry stored", async () => {
    const inner = new Uint8Array(32).fill(0x11);
    const ciphertextHash = new Uint8Array(32).fill(0x22);
    const commitment = signalCommitment(LEADER, inner);

    const ok = stubbed(xdr.ScVal.scvBytes(Buffer.from(commitment)));
    await ok.chain.commitSignal(LEADER, sign, { inner, ciphertextHash, commitment });
    expect(ok.calls()).toEqual([[LEADER, POOL, "commit", [LEADER, Buffer.from(inner), Buffer.from(ciphertextHash)]]]);

    const other = stubbed(xdr.ScVal.scvBytes(Buffer.alloc(32, 0xee)));
    await expect(other.chain.commitSignal(LEADER, sign, { inner, ciphertextHash, commitment })).rejects.toBeInstanceOf(ChainError);
  });

  it("calls the vault's owner functions with their arguments", async () => {
    const { chain, calls } = stubbed();
    await chain.setPolicy(LEADER, sign, VAULT, POLICY);
    await chain.proposeOwner(LEADER, sign, VAULT, OTHER_LEADER);
    await chain.acceptOwner(OTHER_LEADER, sign, VAULT);
    await chain.cancelOwner(LEADER, sign, VAULT);
    expect(calls().map(([source, contract, method]) => [source, contract, method])).toEqual([
      [LEADER, VAULT, "set_policy"],
      [LEADER, VAULT, "propose_owner"],
      [OTHER_LEADER, VAULT, "accept_owner"],
      [LEADER, VAULT, "cancel_owner"],
    ]);
    expect(calls()[0]![3]).toEqual([scValToNative(policyToScVal(POLICY))]);
    expect(calls()[1]![3]).toEqual([OTHER_LEADER]);
    expect(calls()[2]![3]).toEqual([]);
  });

  it("reads the pending owner and the governance views", async () => {
    const none = stubbed();
    expect(await none.chain.pendingOwner(VAULT)).toBeNull();
    expect(await none.chain.pendingKeys()).toBeNull();
    expect(await none.chain.pendingDefaults()).toBeNull();
    expect(none.read.mock.calls.map(([contract, method]) => [contract, method])).toEqual([
      [VAULT, "pending_owner"],
      [VAULT, "pending_keys"],
      [USDC, "pending_defaults"],
    ]);

    const some = stubbed(undefined, new Address(OTHER_LEADER).toScVal());
    expect(await some.chain.pendingOwner(VAULT)).toBe(OTHER_LEADER);

    const lock = stubbed(undefined, nativeToScVal(60n, { type: "u64" }));
    expect(await lock.chain.timelockSecs(POOL)).toBe(60n);
    expect(lock.read.mock.calls[0]!.slice(0, 2)).toEqual([POOL, "timelock_secs"]);
  });
});

describe("swap authorization", () => {
  const plan: SwapPlan = { pool: POOL, tokenIn: USDC, tokenOut: XLM, inIdx: 0, outIdx: 1, amountIn: 5_000_000_000n, minOut: 35_000_000_000n };

  /** Same vectors as `stellar/enclave/src/auth.rs` (`shared_vectors`), computed there with stellar-xdr. */
  it("computes the same authorization payload as the Rust enclave", () => {
    const inv = swapInvocation(VAULT, plan);
    expect(authPayload(TESTNET_PASSPHRASE, 42n, 5050, inv).toString("hex")).toBe(
      "e998ddcef4175658c6a6ae9376a6847c0f93f85d5c0b6379e30a4f93939aaea1",
    );
    expect(authPayload(TESTNET_PASSPHRASE, -7n, 5050, inv).toString("hex")).toBe(
      "ca574cc86bd298e230d076e516d5917004739aa1bf6492022269908b0057dc3f",
    );
  });

  it("builds the swap message byte layout and it verifies under the signer's key", () => {
    const msg = swapMessage(new Uint8Array(32).fill(0xab), new Uint8Array(32).fill(0x11), 0x01020304);
    expect(new TextDecoder().decode(msg.slice(0, 14))).toBe("SIGMAX/swap/v1");
    expect(Array.from(msg.slice(78))).toEqual([1, 2, 3, 4]);
    const kp = Keypair.random();
    expect(kp.verify(Buffer.from(msg), kp.sign(Buffer.from(msg)))).toBe(true);
  });
});
