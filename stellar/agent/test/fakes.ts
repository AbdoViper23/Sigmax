/** In-memory stand-ins for the chain and the enclave, shared by the agent tests. */

import { createHash } from "node:crypto";

import {
  authPayload,
  swapInvocation,
  TESTNET_PASSPHRASE,
  type AssetConfig,
  type Chain,
  type Deployment,
  type Policy,
  type SignalRecord,
  type SubmitResult,
  type SwapPlan,
  type VaultConfig,
  type VaultState,
  type Venue,
} from "@sigmax/stellar-client";
import { StrKey, type xdr } from "@stellar/stellar-sdk";
import { vi } from "vitest";

import type { AuthorizeInput, AuthorizeResponse, EnclaveClient, PlanResponse } from "../src/enclave.js";
import { Relay, type RelayOptions } from "../src/relay.js";

export const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const POOL = "CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD";
export const FOLLOWER_VAULT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
export const OTHER_VAULT = "CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP";
export const LEADER = "GCJRIDGV4EFTNEDBF4VRJLLA66LSJ5KYLGAK5E5HIODF6MZRYEAJI44X";
export const OTHER_LEADER = "GBXGQJWVLWOYHFLVTKWV5FGHA3LNYY2JQKM7OAJAUEQFU6LPCSEFVXON";
export const COMMITMENT = "ab".repeat(32);
export const CIPHERTEXT = "04" + "11".repeat(64 + 16 + 40 + 32);
export const OTHER_CIPHERTEXT = "04" + "33".repeat(64 + 16 + 40 + 32);

/** A distinct, well-formed contract address per `n`. */
export const contractId = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));

export const DEPLOYMENT: Deployment = {
  network: "testnet",
  rpcUrl: "http://rpc.invalid",
  networkPassphrase: TESTNET_PASSPHRASE,
  admin: LEADER,
  contracts: { signalRegistry: contractId(1), enclaveRegistry: contractId(2), vaultFactory: contractId(3) },
  oracle: contractId(4),
  assets: {
    USDC: { token: USDC, code: "USDC", decimals: 7 },
    XLM: { token: XLM, code: "native", decimals: 7 },
  },
  venues: [{ dex: "aquarius", pool: POOL, tokens: [USDC, XLM], feeBps: 100 }],
};

/** The on-chain record of a signal whose leader committed `ciphertext` (hex). */
export const recordFor = (ciphertext: string): SignalRecord => ({
  leader: LEADER,
  seq: 1,
  ledger: 10,
  timestamp: 1000n,
  ciphertextHash: createHash("sha256").update(Buffer.from(ciphertext, "hex")).digest("hex"),
});

/** The record of the signal sealed as `CIPHERTEXT`. */
export const RECORD = recordFor(CIPHERTEXT);

/** The swap every fake authorization signs. */
export const plan: SwapPlan = { pool: POOL, tokenIn: USDC, tokenOut: XLM, inIdx: 0, outIdx: 1, amountIn: 500n, minOut: 3500n };

/** What a fake vault deviates in from "follows LEADER on the deployed pool, registries and oracle". */
export interface FakeVault {
  leader?: string;
  assets?: AssetConfig[];
  venues?: Venue[];
  fundingAsset?: string;
  config?: Partial<VaultConfig>;
}

/**
 * A chain with the given vaults in the factory index, in key order. `vaults` stays live: a test
 * may add a vault or change one after the chain is built. Every commitment is on-chain, as
 * `RECORD` (the leader committed `CIPHERTEXT`), once `commitAfterPolls` lookups have been made.
 */
export function fakeChain(opts: { commitAfterPolls?: number; vaults?: Record<string, FakeVault> } = {}) {
  const vaults = opts.vaults ?? { [FOLLOWER_VAULT]: {}, [OTHER_VAULT]: { leader: OTHER_LEADER } };
  let polls = 0;
  const policy = (vault: string): Policy => ({
    leader: vaults[vault]?.leader ?? LEADER,
    assets: vaults[vault]?.assets ?? [
      { token: USDC, symbol: "USDC", decimals: 7 },
      { token: XLM, symbol: "XLM", decimals: 7 },
    ],
    venues: vaults[vault]?.venues ?? [{ pool: POOL, tokens: [USDC, XLM] }],
    fundingAsset: vaults[vault]?.fundingAsset ?? USDC,
    maxTradeBps: 5000,
    maxTradeUsd: 1n,
    maxDailyUsd: 1n,
    maxDailyTrades: 5,
    maxSlippageBps: 250,
    maxSignalAgeSecs: 3600n,
    maxOracleAgeSecs: 900n,
    expiresAt: 2_000_000_000n,
  });
  return {
    passphrase: TESTNET_PASSPHRASE,
    deployment: DEPLOYMENT,
    vaults,
    signalRecord: vi.fn(async (_commitment: Uint8Array): Promise<SignalRecord | null> =>
      polls++ < (opts.commitAfterPolls ?? 0) ? null : RECORD,
    ),
    vaultCount: vi.fn(async () => Object.keys(vaults).length),
    vaultPage: vi.fn(async (start: number, limit: number) => Object.keys(vaults).slice(start, start + limit)),
    vaultPolicy: vi.fn(async (vault: string) => policy(vault)),
    vaultState: vi.fn(
      async (vault: string): Promise<VaultState> => ({
        vault,
        owner: LEADER,
        config: {
          enclaveRegistry: DEPLOYMENT.contracts.enclaveRegistry,
          signalRegistry: DEPLOYMENT.contracts.signalRegistry,
          oracle: DEPLOYMENT.oracle,
          ...vaults[vault]?.config,
        },
        policy: policy(vault),
        paused: false,
        balances: { [USDC]: 1000n, [XLM]: 0n },
        recent: [],
      }),
    ),
    isSignalUsed: vi.fn(async (_vault: string, _commitment: Uint8Array) => false),
    latestLedger: vi.fn(async () => ({ sequence: 500, closeTime: 1100 })),
    submit: vi.fn(
      async (_source: string, _signer: unknown, op: xdr.Operation): Promise<SubmitResult> => ({ hash: `tx-${op.toXDR("hex").length}` }),
    ),
  };
}

export type FakeChain = ReturnType<typeof fakeChain>;

/**
 * The signature expiration ledger the fake enclave picks: 17 past the fake chain's latest ledger,
 * so a relay that built the entry from its own ledger instead would sign a different payload.
 */
export const ENCLAVE_EXPIRATION = 517;

/** The payload an honest enclave signs for `plan` under `expiration`. */
export const honest = (input: AuthorizeInput, expiration: number) =>
  authPayload(TESTNET_PASSPHRASE, input.nonce, expiration, swapInvocation(input.vault, plan)).toString("hex");

/** The per-pool budget the fake enclave's `/plan` reports. */
export const BUDGET = { [POOL]: "1000000" };

/**
 * An enclave that allocates 500 to every vault it is asked to plan, authorizes `plan` for every
 * vault, chooses `expiration` as the signature expiration ledger, and reports
 * `sign(input, expiration)` as the signed payload.
 */
export function fakeEnclave(opts: { sign?: (input: AuthorizeInput, expiration: number) => string; expiration?: number } = {}) {
  const sign = opts.sign ?? honest;
  const expiration = opts.expiration ?? ENCLAVE_EXPIRATION;
  return {
    submitSignal: vi.fn(async (_commitment: string, _ciphertext: string) => undefined),
    plan: vi.fn(
      async (_commitment: string, vaults: readonly string[]): Promise<PlanResponse> => ({
        allocations: vaults.map((vault) => ({ vault, amount_in: "500" })),
        budget: BUDGET,
      }),
    ),
    authorize: vi.fn(
      async (input: AuthorizeInput): Promise<AuthorizeResponse> => ({
        status: "signed",
        plan: { pool: POOL, token_in: USDC, token_out: XLM, in_idx: 0, out_idx: 1, amount_in: "500", min_out: "3500", usd_value: "1" },
        proof: { signal: input.commitment, expires_at_ledger: expiration, signature: "22".repeat(64) },
        auth_payload: sign(input, expiration),
        signature_expiration_ledger: expiration,
      }),
    ),
  };
}

export type FakeEnclave = ReturnType<typeof fakeEnclave>;

/** The relayer account of `makeRelay`. */
export const RELAYER = LEADER;

/** A `randomInt` under which Fisher-Yates keeps every item where it is. */
export const keepOrder = (n: number) => n - 1;

/**
 * A relay over the fakes, quiet, with pauses of a millisecond, and keeping the factory order of
 * the vaults it trades (`keepOrder`) unless `opts` says otherwise.
 */
export function makeRelay(chain: FakeChain, enclave: FakeEnclave, opts: RelayOptions = {}): Relay {
  return new Relay(
    chain as unknown as Chain,
    enclave as unknown as EnclaveClient,
    { publicKey: RELAYER, signer: async (x) => x },
    { pollIntervalMs: 1, retryDelayMs: 1, signalRetryDelayMs: 1, log: () => {}, randomInt: keepOrder, ...opts },
  );
}

/** Wait until a job is `done`, `partial` or `failed`. */
export async function settle(relay: Relay, commitment = COMMITMENT) {
  await vi.waitFor(
    () => {
      const status = relay.get(commitment)?.status;
      if (status !== "done" && status !== "partial" && status !== "failed") throw new Error(`still ${status}`);
    },
    { timeout: 5_000, interval: 5 },
  );
  return relay.get(commitment)!;
}
