/**
 * TypeScript mirrors of the contract types in `stellar/contracts/types` and their ScVal encoding.
 *
 * A `#[contracttype]` struct is an ScMap keyed by its field names as symbols, sorted. Field names
 * stay snake_case on the wire; the TypeScript shapes use camelCase.
 */

import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";

export interface AssetConfig {
  token: string;
  symbol: string;
  decimals: number;
}

export interface Venue {
  pool: string;
  tokens: string[];
}

export interface Policy {
  leader: string;
  assets: AssetConfig[];
  venues: Venue[];
  /**
   * Token (C...) the follower funds the vault with, normally USDC; one of `assets`. A swap into it
   * is an exit: the vault skips its size, count and volume caps for it.
   */
  fundingAsset: string;
  maxTradeBps: number;
  /** USD, 7 decimals. */
  maxTradeUsd: bigint;
  /** USD, 7 decimals. */
  maxDailyUsd: bigint;
  maxDailyTrades: number;
  maxSlippageBps: number;
  maxSignalAgeSecs: bigint;
  maxOracleAgeSecs: bigint;
  /** Unix seconds. */
  expiresAt: bigint;
}

export interface VaultConfig {
  enclaveRegistry: string;
  signalRegistry: string;
  oracle: string;
}

export interface SignalRecord {
  leader: string;
  seq: number;
  ledger: number;
  timestamp: bigint;
  /** sha256 of the sealed signal the leader handed to the relay: lowercase hex, no `0x`. */
  ciphertextHash: string;
}

export interface TradeMark {
  timestamp: bigint;
  usd: bigint;
}

export interface SwapProof {
  signal: Uint8Array;
  expiresAtLedger: number;
  signature: Uint8Array;
}

/** A proposed admin of a Signal Registry, Enclave Registry or Vault Factory. */
export interface PendingAdmin {
  admin: string;
  /** Unix seconds from which the proposed admin may accept. */
  effectiveAt: bigint;
}

/** A proposed code upgrade of an admin contract. */
export interface PendingUpgrade {
  /** Lowercase hex. */
  wasmHash: string;
  effectiveAt: bigint;
}

/** Enclave keys proposed to the Enclave Registry, lowercase hex. */
export interface PendingKeys {
  signingKey: string;
  encryptionKey: string;
  effectiveAt: bigint;
}

/** New defaults proposed to the Vault Factory for the vaults it creates from then on. */
export interface PendingDefaults {
  /** Lowercase hex. */
  vaultWasm: string;
  config: VaultConfig;
  effectiveAt: bigint;
}

/** One USD in policy units. */
export const USD = 10_000_000n;

/** Highest `Policy.maxSlippageBps` a vault accepts (`MAX_SLIPPAGE_BPS` in `sigmax-types`). */
export const MAX_SLIPPAGE_BPS = 500;

/** Encode a contracttype struct: an ScMap with symbol keys in sorted order. */
export function structToScVal(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: fields[k]! })),
  );
}

const addr = (s: string) => new Address(s).toScVal();
const u32 = (n: number) => xdr.ScVal.scvU32(n);
const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

export function assetConfigToScVal(a: AssetConfig): xdr.ScVal {
  return structToScVal({ token: addr(a.token), symbol: xdr.ScVal.scvSymbol(a.symbol), decimals: u32(a.decimals) });
}

export function venueToScVal(v: Venue): xdr.ScVal {
  return structToScVal({ pool: addr(v.pool), tokens: xdr.ScVal.scvVec(v.tokens.map(addr)) });
}

export function policyToScVal(p: Policy): xdr.ScVal {
  return structToScVal({
    leader: addr(p.leader),
    assets: xdr.ScVal.scvVec(p.assets.map(assetConfigToScVal)),
    venues: xdr.ScVal.scvVec(p.venues.map(venueToScVal)),
    funding_asset: addr(p.fundingAsset),
    max_trade_bps: u32(p.maxTradeBps),
    max_trade_usd: i128(p.maxTradeUsd),
    max_daily_usd: i128(p.maxDailyUsd),
    max_daily_trades: u32(p.maxDailyTrades),
    max_slippage_bps: u32(p.maxSlippageBps),
    max_signal_age_secs: u64(p.maxSignalAgeSecs),
    max_oracle_age_secs: u64(p.maxOracleAgeSecs),
    expires_at: u64(p.expiresAt),
  });
}

export function vaultConfigToScVal(c: VaultConfig): xdr.ScVal {
  return structToScVal({
    enclave_registry: addr(c.enclaveRegistry),
    signal_registry: addr(c.signalRegistry),
    oracle: addr(c.oracle),
  });
}

export function swapProofToScVal(p: SwapProof): xdr.ScVal {
  if (p.signal.length !== 32 || p.signature.length !== 64) throw new Error("bad proof lengths");
  return structToScVal({
    signal: xdr.ScVal.scvBytes(Buffer.from(p.signal)),
    expires_at_ledger: u32(p.expiresAtLedger),
    signature: xdr.ScVal.scvBytes(Buffer.from(p.signature)),
  });
}

/** Symbol keys of an ScMap, in their encoded order. */
export function mapKeys(v: xdr.ScVal): string[] {
  if (v.type !== "scvMap") throw new Error("not a map");
  return (v as unknown as { map: { key: { sym: { toString(): string } } }[] }).map.map((e) => e.key.sym.toString());
}

/** SEP-40 asset `Other(symbol)`, as Reflector's off-chain feed expects. */
export function oracleOtherAsset(symbol: string): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(symbol)]);
}

type Native = Record<string, unknown>;

const big = (v: unknown) => BigInt(v as bigint | number | string);

/**
 * Field `key` of a decoded struct. Throws when it is absent, so a value in an older contract's
 * shape fails loudly here instead of carrying `undefined` on.
 */
function field(n: Native, key: string): unknown {
  if (n[key] === undefined) throw new Error(`contract value has no ${key}: decoded with the wrong contract version?`);
  return n[key];
}

const str = (n: Native, key: string) => field(n, key) as string;
const hexOf = (n: Native, key: string) => Buffer.from(field(n, key) as Uint8Array).toString("hex");

export function policyFromScVal(v: xdr.ScVal): Policy {
  const n = scValToNative(v) as Native;
  return {
    leader: n.leader as string,
    assets: (n.assets as Native[]).map((a) => ({
      token: a.token as string,
      symbol: a.symbol as string,
      decimals: Number(a.decimals),
    })),
    venues: (n.venues as Native[]).map((w) => ({ pool: w.pool as string, tokens: w.tokens as string[] })),
    fundingAsset: str(n, "funding_asset"),
    maxTradeBps: Number(n.max_trade_bps),
    maxTradeUsd: big(n.max_trade_usd),
    maxDailyUsd: big(n.max_daily_usd),
    maxDailyTrades: Number(n.max_daily_trades),
    maxSlippageBps: Number(n.max_slippage_bps),
    maxSignalAgeSecs: big(n.max_signal_age_secs),
    maxOracleAgeSecs: big(n.max_oracle_age_secs),
    expiresAt: big(n.expires_at),
  };
}

const vaultConfigFromNative = (n: Native): VaultConfig => ({
  enclaveRegistry: n.enclave_registry as string,
  signalRegistry: n.signal_registry as string,
  oracle: n.oracle as string,
});

export function vaultConfigFromScVal(v: xdr.ScVal): VaultConfig {
  return vaultConfigFromNative(scValToNative(v) as Native);
}

export function signalRecordFromScVal(v: xdr.ScVal): SignalRecord | null {
  if (v.type === "scvVoid") return null;
  const n = scValToNative(v) as Native;
  return {
    leader: n.leader as string,
    seq: Number(n.seq),
    ledger: Number(n.ledger),
    timestamp: big(n.timestamp),
    ciphertextHash: hexOf(n, "ciphertext_hash"),
  };
}

/** Decode an `Option<T>`: `None` is null, `Some` is decoded by `decode`. */
const option = <T>(v: xdr.ScVal, decode: (n: Native) => T): T | null =>
  v.type === "scvVoid" ? null : decode(scValToNative(v) as Native);

export function pendingAdminFromScVal(v: xdr.ScVal): PendingAdmin | null {
  return option(v, (n) => ({ admin: str(n, "admin"), effectiveAt: big(field(n, "effective_at")) }));
}

export function pendingUpgradeFromScVal(v: xdr.ScVal): PendingUpgrade | null {
  return option(v, (n) => ({ wasmHash: hexOf(n, "wasm_hash"), effectiveAt: big(field(n, "effective_at")) }));
}

export function pendingKeysFromScVal(v: xdr.ScVal): PendingKeys | null {
  return option(v, (n) => ({
    signingKey: hexOf(n, "signing_key"),
    encryptionKey: hexOf(n, "encryption_key"),
    effectiveAt: big(field(n, "effective_at")),
  }));
}

export function pendingDefaultsFromScVal(v: xdr.ScVal): PendingDefaults | null {
  return option(v, (n) => ({
    vaultWasm: hexOf(n, "vault_wasm"),
    config: vaultConfigFromNative(field(n, "config") as Native),
    effectiveAt: big(field(n, "effective_at")),
  }));
}

export function tradeMarksFromScVal(v: xdr.ScVal): TradeMark[] {
  return (scValToNative(v) as Native[]).map((m) => ({ timestamp: big(m.timestamp), usd: big(m.usd) }));
}

export function priceFromScVal(v: xdr.ScVal): { price: bigint; timestamp: bigint } | null {
  if (v.type === "scvVoid") return null;
  const n = scValToNative(v) as Native;
  return { price: big(n.price), timestamp: big(n.timestamp) };
}
