/** Fakes for the indexer and read API tests: events in the RPC's wire format, an RPC, and a chain. */

import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { vi } from "vitest";

import { ChainError, type Policy } from "@sigmax/stellar-client";

import { IndexStore, type StoreLimits } from "../src/index-store.js";
import type { EventFilter, IndexerRpc, RawEvent } from "../src/indexer.js";
import { VaultSnapshot, type SnapshotChain } from "../src/vault-snapshot.js";
import { DEPLOYMENT, POOL, USDC, XLM } from "./fakes.js";

export const REGISTRY = DEPLOYMENT.contracts.signalRegistry;
export const FACTORY = DEPLOYMENT.contracts.vaultFactory;
export const STAMP = { network: "testnet", signalRegistry: REGISTRY, vaultFactory: FACTORY };

const b64 = (v: xdr.ScVal) => v.toXDR("base64");
const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const addr = (s: string) => new Address(s).toScVal();
const map = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k]! })),
  );

/** Event id as the RPC builds it: TOID of (ledger, tx, op) and the event index, fixed width. */
export const eventId = (ledger: number, n = 0) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${String(n).padStart(10, "0")}`;

export const at = (ledger: number) => new Date(1_796_000_000_000 + ledger * 5_000).toISOString();

export function signalEvent(o: { ledger: number; n?: number; leader: string; commitment: string; seq: number; contract?: string }): RawEvent {
  return {
    id: eventId(o.ledger, o.n),
    ledger: o.ledger,
    ledgerClosedAt: at(o.ledger),
    contractId: o.contract ?? REGISTRY,
    txHash: `sig-${o.commitment.slice(0, 8)}`,
    topic: [b64(sym("signal_committed")), b64(addr(o.leader))],
    value: b64(map({ commitment: xdr.ScVal.scvBytes(Buffer.from(o.commitment, "hex")), seq: xdr.ScVal.scvU32(o.seq) })),
  };
}

export function vaultEvent(o: { ledger: number; n?: number; owner: string; leader: string; vault: string; index: number }): RawEvent {
  return {
    id: eventId(o.ledger, o.n),
    ledger: o.ledger,
    ledgerClosedAt: at(o.ledger),
    contractId: FACTORY,
    txHash: `create-${o.index}`,
    topic: [b64(sym("vault_created")), b64(addr(o.owner)), b64(addr(o.leader))],
    value: b64(map({ vault: addr(o.vault), index: xdr.ScVal.scvU32(o.index) })),
  };
}

export function swapEvent(o: {
  ledger: number;
  n?: number;
  vault: string;
  signal: string;
  leader: string;
  amountIn?: bigint;
  minOut?: bigint;
  tx?: string;
  /** Default USDC -> XLM (a buy); swap them for a sell. */
  tokenIn?: string;
  tokenOut?: string;
  /** 7-decimal USD value of `amountIn` (default $0.50). */
  usdValue?: bigint;
}): RawEvent {
  const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
  return {
    id: eventId(o.ledger, o.n),
    ledger: o.ledger,
    ledgerClosedAt: at(o.ledger),
    contractId: o.vault,
    txHash: o.tx ?? `swap-${o.vault.slice(0, 6)}-${o.signal.slice(0, 6)}`,
    topic: [b64(sym("swap_authorized")), b64(xdr.ScVal.scvBytes(Buffer.from(o.signal, "hex"))), b64(addr(o.leader))],
    value: b64(
      map({
        pool: addr(POOL),
        token_in: addr(o.tokenIn ?? USDC),
        token_out: addr(o.tokenOut ?? XLM),
        amount_in: i128(o.amountIn ?? 500n),
        min_amount_out: i128(o.minOut ?? 3_500n),
        usd_value: i128(o.usdValue ?? 5_000_000n),
      }),
    ),
  };
}

/** A vault's `Deposited` (`kind: "deposit"`) or `Withdrawn` event. */
export function transferEvent(o: {
  ledger: number;
  n?: number;
  vault: string;
  kind: "deposit" | "withdraw";
  token?: string;
  account: string;
  amount: bigint;
  tx?: string;
}): RawEvent {
  const deposit = o.kind === "deposit";
  return {
    id: eventId(o.ledger, o.n),
    ledger: o.ledger,
    ledgerClosedAt: at(o.ledger),
    contractId: o.vault,
    txHash: o.tx ?? `${o.kind}-${o.vault.slice(0, 6)}-${o.ledger}-${o.n ?? 0}`,
    topic: [b64(sym(deposit ? "deposited" : "withdrawn")), b64(addr(o.token ?? USDC))],
    value: b64(map({ [deposit ? "from" : "to"]: addr(o.account), amount: nativeToScVal(o.amount, { type: "i128" }) })),
  };
}

/** As the RPC matches: every segment, and the same number of segments as the event's topic. */
const matches = (e: RawEvent, filters: EventFilter[]) =>
  filters.some((f) => {
    if (f.contractIds && !f.contractIds.includes(e.contractId)) return false;
    if (f.topics && !f.topics.some((t) => t.length === (e.topic?.length ?? 0) && t.every((seg, i) => seg === "*" || seg === e.topic?.[i]))) return false;
    return true;
  });

/** An RPC over a fixed list of events, with a movable retention window. */
export function fakeRpc(opts: { events?: RawEvent[]; oldest?: number; latest?: number; maxScan?: number } = {}) {
  const state = {
    events: opts.events ?? [],
    oldest: opts.oldest ?? 100,
    latest: opts.latest ?? 1_000,
    /** Windows wider than this are refused as too expensive. */
    maxScan: opts.maxScan ?? Number.POSITIVE_INFINITY,
    txs: new Map<string, Awaited<ReturnType<IndexerRpc["transaction"]>>>(),
  };
  const rpc = {
    state,
    ledgers: vi.fn(async () => ({ oldest: state.oldest, latest: state.latest })),
    events: vi.fn(async (req: { startLedger: number; endLedger: number; filters: EventFilter[]; limit: number }) => {
      if (req.startLedger < state.oldest || req.startLedger > state.latest) {
        throw { code: -32600, message: `startLedger must be within the ledger range: ${state.oldest} - ${state.latest}` };
      }
      if (req.endLedger - req.startLedger > state.maxScan) throw { code: -32001, message: "request exceeded processing limit threshold" };
      return state.events
        .filter((e) => e.ledger >= req.startLedger && e.ledger < req.endLedger && matches(e, req.filters))
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, req.limit);
    }),
    transaction: vi.fn(async (hash: string) => state.txs.get(hash) ?? { status: "missing" as const }),
    ledgerTime: vi.fn(async (ledger: number) => (ledger >= state.oldest && ledger <= state.latest ? at(ledger) : null)),
  };
  return rpc satisfies IndexerRpc;
}

export type FakeRpc = ReturnType<typeof fakeRpc>;

export interface ChainVault {
  owner: string;
  leader: string;
  /** Base units, 7 decimals. */
  usdc?: bigint;
  xlm?: bigint;
  /** The policy does not decode. */
  broken?: boolean;
}

/** Oracle prices: 1 USDC = $1, 1 XLM = $0.25, 14 decimals as Reflector. */
export const PRICES = { USDC: 10n ** 14n, XLM: 25n * 10n ** 12n };

/** A chain with the given factory vaults (in key order) and registry signal counts. */
export function snapshotChain(vaults: Record<string, ChainVault>, leaderCounts: Record<string, number> = {}) {
  const chain = {
    deployment: DEPLOYMENT,
    vaults,
    leaderCounts,
    vaultCount: vi.fn(async () => Object.keys(vaults).length),
    vaultPage: vi.fn(async (start: number, limit: number) => Object.keys(vaults).slice(start, start + limit)),
    vaultPolicy: vi.fn(async (vault: string): Promise<Policy> => {
      const v = vaults[vault];
      if (!v || v.broken) throw new ChainError("policy does not decode");
      return {
        leader: v.leader,
        assets: [
          { token: USDC, symbol: "USDC", decimals: 7 },
          { token: XLM, symbol: "XLM", decimals: 7 },
        ],
        venues: [{ pool: POOL, tokens: [USDC, XLM] }],
        fundingAsset: USDC,
        maxTradeBps: 5000,
        maxTradeUsd: 1n,
        maxDailyUsd: 1n,
        maxDailyTrades: 5,
        maxSlippageBps: 250,
        maxSignalAgeSecs: 3600n,
        maxOracleAgeSecs: 900n,
        expiresAt: 2_000_000_000n,
      };
    }),
    read: vi.fn(async (contract: string, method: string, args: xdr.ScVal[] = []) => {
      if (method === "owner") return addr(vaults[contract]!.owner);
      if (method === "leader_count") {
        const leader = Address.fromScVal(args[0]!).toString();
        return xdr.ScVal.scvU32(leaderCounts[leader] ?? 0);
      }
      throw new Error(`unexpected read ${method}`);
    }),
    tokenBalance: vi.fn(async (token: string, vault: string) => (token === USDC ? vaults[vault]?.usdc : vaults[vault]?.xlm) ?? 0n),
    oracleState: vi.fn(async (symbols: string[]) => ({
      decimals: 14,
      prices: Object.fromEntries(symbols.filter((s) => s in PRICES).map((s) => [s, { price: PRICES[s as keyof typeof PRICES], timestamp: 1n }])),
    })),
  };
  return chain;
}

export type FakeSnapshotChain = ReturnType<typeof snapshotChain>;

export const newSnapshot = (chain: FakeSnapshotChain) => new VaultSnapshot(chain as unknown as SnapshotChain, { log: () => {} });

export const newStore = (file?: string, limits?: StoreLimits) => new IndexStore(STAMP, file, limits);
