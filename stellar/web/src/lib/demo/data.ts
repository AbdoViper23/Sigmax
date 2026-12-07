/**
 * The demo build's dataset: invented, illustrative, never real Testnet addresses or results.
 *
 * Every address is a valid strkey made from a fixed label (accounts from ed25519 seeds, so the demo
 * wallet can really sign SEP-53 messages for them; contracts from 32 hashed bytes), and every hash
 * is 64 hex characters of a hashed label. Times are relative to `now`, the moment the dataset is
 * first built, so "last signal", the 24-hour meters and the copying period stay current whenever
 * the demo is opened.
 *
 * One trade list drives everything: each leader's finished and open trades give its signals, its
 * stats, its positions and the follower vaults' positions, swaps, balances and outcomes. Nothing is
 * computed at import time: `demoData()` builds the set on first use, so a normal build drops it.
 */

import type { AssetConfig, Deployment, Policy, TradeMark, VaultState } from "@sigmax/stellar-client";
import { hash, Keypair, StrKey } from "@stellar/stellar-sdk";

import type { LeaderIdentity } from "../leaders";
import type { SignalNote } from "../notebook";
import type { VaultOutcome, VaultSummary } from "../portfolio";
import type { Holdings, LeaderPosition, VaultPosition } from "../positions";
import type {
  AdminApplications,
  Application,
  CopiedTrade,
  IndexStatus,
  LeaderDetail,
  LeaderSignal,
  LeaderSummary,
  OutcomeReason,
  RelayHealth,
  SignalJob,
  VaultResult,
} from "../relay";

// -- units and ids -------------------------------------------------------------------------------

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 7 decimals: every demo asset, USD and price. */
const ONE = 10_000_000n;
/** Seconds per ledger, for ledger numbers that move with time. */
const LEDGER_SECS = 5;
/** A copied swap lands this long after its signal is committed. */
const SWAP_DELAY = 9_000;

type DemoSymbol = "USDC" | "XLM" | "BTC" | "ETH" | "AQUA" | "EURC";
type Traded = Exclude<DemoSymbol, "USDC">;
const DEMO_SYMBOLS: readonly DemoSymbol[] = ["USDC", "XLM", "BTC", "ETH", "AQUA", "EURC"];
/** Traded against USDC, one pool each. XLM first: it is the primary venue the landing page reads. */
const TRADED: readonly Traded[] = ["XLM", "BTC", "ETH", "AQUA", "EURC"];

/** USD per whole unit, now. Illustrative round figures. */
const DEMO_PRICES: Record<DemoSymbol, number> = { USDC: 1, XLM: 0.421, BTC: 97_180, ETH: 3_642, AQUA: 0.0214, EURC: 1.056 };
/** How far an earlier entry price may sit from today's, per asset. */
const VOLATILITY: Record<Traded, number> = { XLM: 0.12, BTC: 0.07, ETH: 0.09, AQUA: 0.2, EURC: 0.012 };

const seed = (label: string): Buffer => Buffer.from(hash(Buffer.from(`sigmax-demo/${label}`)));
const keypairOf = (label: string) => Keypair.fromRawEd25519Seed(seed(`account/${label}`));
const contractOf = (label: string) => StrKey.encodeContract(seed(`contract/${label}`));
/** 64 lowercase hex characters, fixed per label: transaction hashes, commitments, Wasm hashes. */
const hex64 = (label: string) => seed(`hex/${label}`).toString("hex");

/** A small deterministic generator (mulberry32), seeded from a label. */
function rng(label: string): () => number {
  let a = seed(`rng/${label}`).readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A decimal number as 7-decimal base units. */
const units = (n: number): bigint => BigInt(Math.round(n * 1e7));
/** Base units as a 7-decimal string, "0.4210000". */
function decimal(u: bigint): string {
  const neg = u < 0n;
  const a = neg ? -u : u;
  return `${neg ? "-" : ""}${a / ONE}.${(a % ONE).toString().padStart(7, "0")}`;
}
/** `num / den - 1` in percent, 2 decimals. */
const pctOf = (num: bigint, den: bigint) => (Number((num * 1_000_000n) / den) / 10_000 - 100).toFixed(2);
const iso = (ms: number) => new Date(ms).toISOString();
/** A price as a leader would type it: 2 decimals from 1,000, 4 from 1, 6 below. */
const priceText = (n: number) => (n >= 1_000 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toFixed(6));
const resultAfter = (spent: bigint, resultBps: number) => (spent * BigInt(10_000 + resultBps)) / 10_000n;

// -- the people ----------------------------------------------------------------------------------

export type DemoRole = "visitor" | "follower" | "leader" | "admin";
export const DEMO_ROLES: readonly DemoRole[] = ["visitor", "follower", "leader", "admin"];
type LeaderId = "atlas" | "nova" | "kite" | "orion" | "vega";

interface LeaderSpec {
  id: LeaderId;
  name: string;
  /** Shown as the leader's verified domain (`.example` is reserved: it can never be a real site). */
  domain: string | null;
  listed: boolean;
  followers: number;
  fundsUsd: number;
  /** Days ago of the first trade. */
  since: number;
  /** Results in percent, oldest first. */
  finished: { asset: Traded; result: number }[];
  /** Change since entry, percent. */
  open: { asset: Traded; change: number; hoursAgo: number }[];
}

/** Each listed leader's results add up to a positive sum; the featured one (most followed) clearly so. */
const LEADER_SPECS: readonly LeaderSpec[] = [
  {
    id: "atlas",
    name: "Atlas",
    domain: "atlas.example",
    listed: true,
    followers: 38,
    fundsUsd: 186_400,
    since: 41,
    finished: [
      { asset: "XLM", result: 4.2 },
      { asset: "BTC", result: -1.3 },
      { asset: "ETH", result: 6.8 },
      { asset: "AQUA", result: 2.1 },
      { asset: "XLM", result: -2.6 },
      { asset: "EURC", result: 0.9 },
      { asset: "BTC", result: 1.2 },
      { asset: "ETH", result: -0.9 },
      { asset: "XLM", result: 8.4 },
      { asset: "AQUA", result: 2.7 },
      { asset: "BTC", result: -1.8 },
      { asset: "ETH", result: 5.1 },
    ],
    open: [
      { asset: "AQUA", change: -0.9, hoursAgo: 60 },
      { asset: "XLM", change: 3.4, hoursAgo: 10 },
    ],
  },
  {
    id: "nova",
    name: "Nova",
    domain: "nova.example",
    listed: true,
    followers: 24,
    fundsUsd: 142_900,
    since: 40,
    finished: [
      { asset: "BTC", result: 2.4 },
      { asset: "ETH", result: 1.1 },
      { asset: "BTC", result: -0.8 },
      { asset: "EURC", result: 1.1 },
      { asset: "ETH", result: -1.6 },
      { asset: "BTC", result: 0.9 },
      { asset: "XLM", result: 2.2 },
      { asset: "ETH", result: -0.6 },
      { asset: "BTC", result: 4.6 },
    ],
    open: [{ asset: "BTC", change: 1.8, hoursAgo: 20 }],
  },
  {
    id: "kite",
    name: "Kite",
    domain: "kite.example",
    listed: true,
    followers: 15,
    fundsUsd: 61_250,
    since: 38,
    finished: [
      { asset: "AQUA", result: 7.2 },
      { asset: "XLM", result: -3.4 },
      { asset: "AQUA", result: 9.0 },
      { asset: "XLM", result: -3.9 },
      { asset: "AQUA", result: 1.6 },
      { asset: "XLM", result: -2.2 },
      { asset: "AQUA", result: 3.1 },
    ],
    open: [{ asset: "XLM", change: 2.6, hoursAgo: 96 }],
  },
  {
    id: "orion",
    name: "Orion",
    domain: "orion.example",
    listed: true,
    followers: 9,
    fundsUsd: 28_700,
    since: 36,
    finished: [
      { asset: "EURC", result: 0.8 },
      { asset: "XLM", result: 0.8 },
      { asset: "ETH", result: -1.1 },
      { asset: "EURC", result: 1.0 },
      { asset: "XLM", result: -0.7 },
      { asset: "ETH", result: 1.9 },
    ],
    open: [],
  },
  {
    id: "vega",
    name: "Vega",
    domain: null,
    listed: false,
    followers: 3,
    fundsUsd: 4_100,
    since: 30,
    finished: [
      { asset: "XLM", result: 1.2 },
      { asset: "BTC", result: -2.0 },
      { asset: "XLM", result: 0.9 },
      { asset: "ETH", result: 1.5 },
    ],
    open: [],
  },
];

/** The demo follower's vaults: which leader, when created, deposits and withdrawals, and one skipped entry each. */
const FOLLOWER_VAULTS: readonly {
  leader: LeaderId;
  createdDaysAgo: number;
  deposits: { usd: number; daysAgo: number }[];
  withdrawals: { usd: number; daysAgo: number }[];
  /** The `nth` entry after the vault was created was skipped for `reason`. */
  skip: { nth: number; reason: OutcomeReason };
  /** Days left in the copying period. */
  expiresInDays: number;
}[] = [
  {
    leader: "atlas",
    createdDaysAgo: 33,
    deposits: [
      { usd: 5_000, daysAgo: 33 },
      { usd: 1_500, daysAgo: 12 },
    ],
    withdrawals: [{ usd: 400, daysAgo: 6 }],
    skip: { nth: 2, reason: "limit_daily" },
    expiresInDays: 23,
  },
  {
    leader: "nova",
    createdDaysAgo: 22,
    deposits: [{ usd: 3_000, daysAgo: 22 }],
    withdrawals: [],
    skip: { nth: 1, reason: "price_band" },
    expiresInDays: 5,
  },
];

/** Share of the vault's funding balance an entry spends, and the per-trade cap (USD). */
const ENTRY_SHARE_BPS = 2_000;
const MAX_TRADE_USD = 1_000;
const POOL_FEE_BPS = 100;
const ORACLE_DECIMALS = 14;
const HISTORY_DAYS = 50;

// -- shapes -------------------------------------------------------------------------------------

interface Amounts {
  amountIn: bigint;
  amountOut: bigint;
}

export interface DemoSignal {
  leader: string;
  seq: number;
  commitment: string;
  kind: "entry" | "close";
  at: number;
  ledger: number;
  tx: string;
  /** Token traded, and the funding token (USDC). */
  asset: string;
  funding: string;
  pool: string;
  /** For a close: the entry's commitment. */
  entryRef?: string;
  submitted: number;
  skipped: number;
  reasons: Partial<Record<OutcomeReason, number>>;
  /** Vaults that took part: the ones that swapped first, then the skipped ones. */
  vaults: string[];
  /** Why each skipped vault did not swap, parallel to `vaults.slice(submitted)`. */
  skipReasons: OutcomeReason[];
  /** What each swapping vault paid in and got out (base units), parallel to `vaults`. */
  amounts: Amounts[];
  sizeBps: number;
  takeProfit?: string;
  stopLoss?: string;
}

export interface DemoLeader {
  id: LeaderId;
  name: string;
  address: string;
  domain: string | null;
  listed: boolean;
  summary: LeaderSummary;
  /** Newest first. */
  signals: DemoSignal[];
  /** Newest closed first. */
  closed: LeaderPosition[];
  open: LeaderPosition[];
  holdings: Holdings;
  /** Finished trades' swaps, newest first (the public `recentTrades`). */
  publicTrades: CopiedTrade[];
  /** Every swap, open trades' too (the leader's own read). */
  ownTrades: CopiedTrade[];
}

export interface DemoVault {
  vault: string;
  leader: string;
  createdAt: number;
  state: VaultState;
  /** Open first, then newest first. */
  positions: VaultPosition[];
  /** Newest first. */
  activity: CopiedTrade[];
  summary: VaultSummary;
  outcomes: VaultOutcome[];
}

export interface DemoData {
  now: number;
  deployment: Deployment;
  follower: string;
  admin: string;
  leaders: DemoLeader[];
  vaults: DemoVault[];
  /** Every other factory vault (the leaders' other followers). */
  otherVaults: string[];
  /** The owner every other vault reads as (one invented account). */
  otherOwner: string;
  applications: AdminApplications;
  /** Address -> what its wallet holds, token -> base units. */
  wallets: Map<string, Map<string, bigint>>;
  /** Address -> seed label of its keypair (the demo wallet signs with it). */
  signers: Map<string, string>;
  notes: Map<string, SignalNote[]>;
  identity: Map<string, LeaderIdentity>;
  health: RelayHealth;
  index: IndexStatus;
  enclave: { signingKey: Uint8Array; encryptionKey: Uint8Array };
  /** Token -> oracle price, `oracleDecimals` decimals. */
  oracle: Map<string, bigint>;
  oracleDecimals: number;
  /** Pool -> its tokens and reserves, in pool order. */
  pools: Map<string, { tokens: string[]; reserves: bigint[]; feeBps: number }>;
  ledger: { sequence: number; closeTime: number };
  timelockSecs: number;
}

interface LeaderTrade {
  asset: Traded;
  openedAt: number;
  closedAt: number | null;
  /** Entry price, 7-decimal units of USDC per whole asset. */
  entry: bigint;
  /** Finished: the result in basis points. */
  resultBps: number | null;
  entrySignal?: DemoSignal;
  closeSignal?: DemoSignal;
}

// -- the build ----------------------------------------------------------------------------------

export function buildDemoData(now: number): DemoData {
  const ledgerNow = 1_642_880;
  const ledgerAt = (t: number) => ledgerNow - Math.round((now - t) / 1000 / LEDGER_SECS);

  // Accounts and contracts.
  const signers = new Map<string, string>();
  const account = (label: string) => {
    const a = keypairOf(label).publicKey();
    signers.set(a, label);
    return a;
  };
  const admin = account("admin");
  const follower = account("follower");
  const relayer = account("relayer");
  const otherOwner = account("other-owner");
  const channels = [account("channel-1"), account("channel-2"), account("channel-3")];
  const enclaveKp = keypairOf("enclave");
  const enclaveSigning = new Uint8Array(enclaveKp.rawPublicKey());
  const enclaveEncryption = new Uint8Array(65);
  enclaveEncryption[0] = 4;
  enclaveEncryption.set(seed("enclave-encryption/x"), 1);
  enclaveEncryption.set(seed("enclave-encryption/y"), 33);

  const issuer = account("issuer");
  const token = Object.fromEntries(DEMO_SYMBOLS.map((s) => [s, contractOf(`token/${s}`)])) as Record<DemoSymbol, string>;
  const pool = Object.fromEntries(TRADED.map((s) => [s, contractOf(`pool/${s}-USDC`)])) as Record<Traded, string>;
  const symbolOfToken = new Map(DEMO_SYMBOLS.map((s) => [token[s], s]));

  const deployment: Deployment = {
    network: "testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    deployedAt: iso(now - HISTORY_DAYS * DAY),
    admin,
    timelockSecs: 86_400,
    contracts: {
      signalRegistry: contractOf("signal-registry"),
      enclaveRegistry: contractOf("enclave-registry"),
      vaultFactory: contractOf("vault-factory"),
    },
    wasm: {
      signalRegistry: hex64("wasm/signal-registry"),
      enclaveRegistry: hex64("wasm/enclave-registry"),
      vault: hex64("wasm/vault"),
      vaultFactory: hex64("wasm/vault-factory"),
    },
    oracle: contractOf("oracle"),
    assets: Object.fromEntries(
      DEMO_SYMBOLS.map((s) => [s, s === "XLM" ? { token: token[s], code: "native", decimals: 7 } : { token: token[s], code: s, issuer, decimals: 7 }]),
    ),
    venues: TRADED.map((s) => ({ dex: "aquarius" as const, pool: pool[s], tokens: [token.USDC, token[s]], feeBps: POOL_FEE_BPS })),
  };
  const assets: AssetConfig[] = DEMO_SYMBOLS.map((s) => ({ token: token[s], symbol: s, decimals: 7 }));

  // Prices: the oracle at the round figures; each pool a hair off it.
  const priceUnits = (s: DemoSymbol) => units(DEMO_PRICES[s]);
  const oracle = new Map<string, bigint>(DEMO_SYMBOLS.map((s) => [token[s], priceUnits(s) * 10n ** BigInt(ORACLE_DECIMALS - 7)]));
  const pools = new Map<string, { tokens: string[]; reserves: bigint[]; feeBps: number }>();
  const depthUsd: Record<Traded, number> = { XLM: 12_620_000, BTC: 34_800_000, ETH: 21_500_000, AQUA: 4_840_000, EURC: 9_120_000 };
  const drift: Record<Traded, number> = { XLM: 0.0012, BTC: -0.0008, ETH: 0.0005, AQUA: 0.0031, EURC: -0.0004 };
  for (const s of TRADED) {
    const usdc = units(depthUsd[s]);
    const asset = units(depthUsd[s] / (DEMO_PRICES[s] * (1 + drift[s])));
    pools.set(pool[s], { tokens: [token.USDC, token[s]], reserves: [usdc, asset], feeBps: POOL_FEE_BPS });
  }

  // Each follower vault is the first vault of its leader's followers.
  const followerVaultOf = new Map<LeaderId, string>(FOLLOWER_VAULTS.map((v) => [v.leader, contractOf(`vault/follower/${v.leader}`)]));
  const followerVaults = new Set(followerVaultOf.values());
  const otherVaults: string[] = [];

  const leaders: DemoLeader[] = [];
  const tradesOf = new Map<LeaderId, LeaderTrade[]>();
  const notes = new Map<string, SignalNote[]>();
  const identity = new Map<string, LeaderIdentity>();

  // -- leaders: trades, then signals ---------------------------------------------------------------
  for (const spec of LEADER_SPECS) {
    const address = account(`leader/${spec.id}`);
    const rand = rng(`leader/${spec.id}`);
    const followerVault = followerVaultOf.get(spec.id);
    const fv = FOLLOWER_VAULTS.find((v) => v.leader === spec.id);
    const followerSince = fv ? now - fv.createdDaysAgo * DAY : Infinity;
    const vaultIds = [...(followerVault ? [followerVault] : [])];
    for (let i = vaultIds.length; i < spec.followers; i++) vaultIds.push(contractOf(`vault/${spec.id}/${i}`));
    otherVaults.push(...vaultIds.filter((v) => !followerVaults.has(v)));

    // Followers grow over the period; the follower's vault counts from the day it was created.
    const start = now - (spec.since + 3) * DAY;
    const followersAt = (t: number) => Math.max(2, Math.min(spec.followers, Math.round(spec.followers * (0.45 + (0.55 * (t - start)) / (now - start)))));
    const eligibleAt = (t: number) => vaultIds.slice(0, followersAt(t)).filter((v) => v !== followerVault || t > followerSince);
    const perVaultUsd = ((spec.fundsUsd / spec.followers) * ENTRY_SHARE_BPS) / 10_000;

    // Finished trades spread from `since` days ago to a day and a half ago; open ones are recent.
    const step = ((spec.since - 1.5) * DAY) / spec.finished.length;
    const trades: LeaderTrade[] = spec.finished.map((f, i) => {
      const openedAt = now - spec.since * DAY + i * step + rand() * 0.15 * step;
      const closedAt = Math.min(openedAt + step * (0.4 + rand() * 0.45), now - 30 * HOUR);
      const entry = units(DEMO_PRICES[f.asset] * (1 + VOLATILITY[f.asset] * (rand() * 2 - 1)));
      return { asset: f.asset, openedAt, closedAt, entry, resultBps: Math.round(f.result * 100) };
    });
    for (const o of spec.open) {
      trades.push({ asset: o.asset, openedAt: now - o.hoursAgo * HOUR, closedAt: null, entry: units(DEMO_PRICES[o.asset] / (1 + o.change / 100)), resultBps: null });
    }
    tradesOf.set(spec.id, trades);
    const followerSkips = fv ? trades.filter((t) => t.openedAt > followerSince)[fv.skip.nth] : undefined;

    const events = trades
      .flatMap((t) => [{ t, kind: "entry" as const, at: t.openedAt }, ...(t.closedAt === null ? [] : [{ t, kind: "close" as const, at: t.closedAt }])])
      .sort((a, b) => a.at - b.at);
    const reasonsPool: OutcomeReason[] = ["limit_daily", "price_band", "below_min_size", "paused"];
    const signals: DemoSignal[] = events.map((e, i) => {
      const seq = i + 1;
      const eligible = eligibleAt(e.at);
      const base = {
        leader: address,
        seq,
        commitment: hex64(`commit/${spec.id}/${seq}`),
        at: e.at,
        ledger: ledgerAt(e.at),
        tx: hex64(`tx/commit/${spec.id}/${seq}`),
        asset: token[e.t.asset],
        funding: token.USDC,
        pool: pool[e.t.asset],
      };
      if (e.kind === "entry") {
        // A few vaults skip by their own limits; never the follower's, except its one skipped entry.
        const others = eligible.filter((v) => v !== followerVault);
        const count = Math.min(rand() < 0.5 ? 0 : rand() < 0.7 ? 1 : 2, others.length - 1);
        const skippers = others.slice(others.length - count);
        const skipReasons = skippers.map(() => reasonsPool[Math.floor(rand() * reasonsPool.length)]!);
        if (e.t === followerSkips && followerVault && eligible.includes(followerVault)) {
          skippers.unshift(followerVault);
          skipReasons.unshift(fv!.skip.reason);
        }
        const takers = eligible.filter((v) => !skippers.includes(v));
        // The follower's own amounts are filled in by its vault's run below.
        const amounts = takers.map((): Amounts => {
          const amountIn = units(perVaultUsd * (0.85 + rand() * 0.3));
          return { amountIn, amountOut: (amountIn * ONE) / e.t.entry };
        });
        const entryPrice = Number(e.t.entry) / 1e7;
        const s: DemoSignal = {
          ...base,
          kind: "entry",
          submitted: takers.length,
          skipped: skippers.length,
          reasons: countReasons(skipReasons),
          vaults: [...takers, ...skippers],
          skipReasons,
          amounts,
          sizeBps: ENTRY_SHARE_BPS,
          takeProfit: priceText(entryPrice * (1.06 + rand() * 0.04)),
          stopLoss: priceText(entryPrice * (0.97 - rand() * 0.01)),
        };
        e.t.entrySignal = s;
        return s;
      }
      // A close: the vaults that bought sell; the rest held none (`no_balance`, not a miss).
      const entry = e.t.entrySignal!;
      const holders = entry.vaults.slice(0, entry.submitted);
      const notHolding = eligible.filter((v) => !holders.includes(v));
      const skipReasons = notHolding.map((): OutcomeReason => "no_balance");
      const s: DemoSignal = {
        ...base,
        kind: "close",
        entryRef: entry.commitment,
        submitted: holders.length,
        skipped: notHolding.length,
        reasons: countReasons(skipReasons),
        vaults: [...holders, ...notHolding],
        skipReasons,
        amounts: [],
        sizeBps: 10_000,
      };
      e.t.closeSignal = s;
      return s;
    });

    leaders.push({
      id: spec.id,
      name: spec.name,
      address,
      domain: spec.domain,
      listed: spec.listed,
      summary: {
        address,
        signals: signals.length,
        lastSignalAt: iso(signals[signals.length - 1]!.at),
        followers: spec.followers,
        delegatedUsd: units(spec.fundsUsd).toString(),
        copiedTrades: signals.reduce((n, s) => n + s.submitted, 0),
      },
      signals: [...signals].reverse(),
      closed: [],
      open: [],
      holdings: {},
      publicTrades: [],
      ownTrades: [],
    });
    identity.set(
      address,
      spec.domain
        ? { address, homeDomain: spec.domain, verified: true, checkedAt: iso(now - 7 * 60_000) }
        : { address, homeDomain: null, verified: false, checkedAt: iso(now - 7 * 60_000), reason: "the account has no home domain" },
    );
  }

  // -- the follower's vaults ---------------------------------------------------------------------
  // Each vault's deposits, withdrawals, entries and exits run in time order, so its trade sizes
  // follow its balance and the balances it ends with are exactly what the trades left.
  const vaults: DemoVault[] = [];
  for (const fv of FOLLOWER_VAULTS) {
    const l = leaders.find((x) => x.id === fv.leader)!;
    const trades = tradesOf.get(fv.leader)!;
    const vault = followerVaultOf.get(fv.leader)!;
    const createdAt = now - fv.createdDaysAgo * DAY;
    let usdc = 0n;
    const holding = new Map<string, bigint>();
    const deposits: VaultSummary["deposits"] = [];
    const withdrawals: VaultSummary["withdrawals"] = [];
    const steps: { at: number; run: () => void }[] = [];
    fv.deposits.forEach((d, i) => {
      const at = now - d.daysAgo * DAY + 20 * 60_000;
      steps.push({
        at,
        run: () => {
          usdc += units(d.usd);
          deposits.push({ token: token.USDC, amount: units(d.usd).toString(), from: follower, tx: hex64(`tx/deposit/${vault}/${i}`), ledger: ledgerAt(at), at: iso(at) });
        },
      });
    });
    fv.withdrawals.forEach((w, i) => {
      const at = now - w.daysAgo * DAY;
      steps.push({
        at,
        run: () => {
          usdc -= units(w.usd);
          withdrawals.push({ token: token.USDC, amount: units(w.usd).toString(), to: follower, tx: hex64(`tx/withdraw/${vault}/${i}`), ledger: ledgerAt(at), at: iso(at) });
        },
      });
    });
    const slot = (s: DemoSignal) => s.vaults.slice(0, s.submitted).indexOf(vault);
    const copied = trades.filter((t) => t.entrySignal && slot(t.entrySignal) >= 0);
    for (const t of copied) {
      const entry = t.entrySignal!;
      const asset = token[t.asset];
      steps.push({
        at: t.openedAt + SWAP_DELAY,
        run: () => {
          const share = (usdc * BigInt(ENTRY_SHARE_BPS)) / 10_000n;
          const cap = units(MAX_TRADE_USD);
          const spent = ((share < cap ? share : cap) / 100_000n) * 100_000n;
          const bought = (spent * ONE) / t.entry;
          usdc -= spent;
          holding.set(asset, (holding.get(asset) ?? 0n) + bought);
          entry.amounts[slot(entry)] = { amountIn: spent, amountOut: bought };
        },
      });
      if (t.closedAt !== null) {
        steps.push({
          at: t.closedAt + SWAP_DELAY,
          run: () => {
            const { amountIn: spent, amountOut: bought } = entry.amounts[slot(entry)]!;
            usdc += resultAfter(spent, t.resultBps!);
            holding.set(asset, (holding.get(asset) ?? 0n) - bought);
          },
        });
      }
    }
    steps.sort((a, b) => a.at - b.at).forEach((s) => s.run());

    const positions: VaultPosition[] = [];
    const activity: CopiedTrade[] = [];
    const recent: TradeMark[] = [];
    for (const t of copied) {
      const entry = t.entrySignal!;
      const { amountIn: spent, amountOut: bought } = entry.amounts[slot(entry)]!;
      const asset = token[t.asset];
      const swap = (s: DemoSignal, tokenIn: string, tokenOut: string, a: Amounts): CopiedTrade => ({
        vault,
        signal: s.commitment,
        signalSeq: s.seq,
        leader: l.address,
        pool: s.pool,
        tokenIn,
        tokenOut,
        amountIn: a.amountIn.toString(),
        amountOut: a.amountOut.toString(),
        minOut: ((a.amountOut * 99n) / 100n).toString(),
        usdValue: (tokenIn === token.USDC ? a.amountIn : a.amountOut).toString(),
        tx: hex64(`tx/swap/${vault}/${s.seq}`),
        ledger: ledgerAt(s.at + SWAP_DELAY),
        at: iso(s.at + SWAP_DELAY),
      });
      const entrySwap = swap(entry, token.USDC, asset, { amountIn: spent, amountOut: bought });
      activity.push(entrySwap);
      if (now - entry.at < DAY) recent.push({ timestamp: BigInt(Math.floor((entry.at + SWAP_DELAY) / 1000)), usd: spent });
      const common = {
        id: `${vault}:${asset}:${entry.seq}`,
        vault,
        leader: l.address,
        asset,
        fundingAsset: token.USDC,
        assetDecimals: 7,
        fundingDecimals: 7,
        openedAt: entrySwap.at,
        complete: true,
        priced: true,
        spent: spent.toString(),
        bought: bought.toString(),
        avgEntryPrice: decimal((spent * ONE) / bought),
        poolFeeBps: POOL_FEE_BPS,
        entries: [{ signalSeq: entry.seq, tx: entrySwap.tx, at: entrySwap.at, spent: spent.toString(), bought: bought.toString(), exact: true }],
        deposited: "0",
        withdrawn: "0",
      };
      if (t.closeSignal) {
        const received = resultAfter(spent, t.resultBps!);
        const exitSwap = swap(t.closeSignal, asset, token.USDC, { amountIn: bought, amountOut: received });
        activity.push(exitSwap);
        positions.push({
          ...common,
          state: "closed",
          closedAt: exitSwap.at,
          closedBy: "signal",
          sold: bought.toString(),
          received: received.toString(),
          avgExitPrice: decimal((received * ONE) / bought),
          holding: "0",
          currentPrice: null,
          currentValue: null,
          resultPct: (t.resultBps! / 100).toFixed(2),
          exits: [{ signalSeq: t.closeSignal.seq, via: "signal", tx: exitSwap.tx, at: exitSwap.at, sold: bought.toString(), received: received.toString(), exact: true }],
        });
      } else {
        const current = priceUnits(t.asset);
        const value = (bought * current) / ONE;
        positions.push({
          ...common,
          state: "open",
          sold: "0",
          received: "0",
          avgExitPrice: null,
          holding: bought.toString(),
          currentPrice: decimal(current),
          currentValue: value.toString(),
          resultPct: pctOf(value, spent),
          exits: [],
        });
      }
    }
    positions.sort((a, b) => (a.state !== b.state ? (a.state === "open" ? -1 : 1) : Date.parse(b.closedAt ?? b.openedAt!) - Date.parse(a.closedAt ?? a.openedAt!)));
    activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

    // Outcomes: every signal of the leader since the vault was created.
    const outcomes: VaultOutcome[] = [...l.signals]
      .filter((s) => s.at > createdAt && s.vaults.includes(vault))
      .map((s) => {
        const i = s.vaults.indexOf(vault);
        const copiedIt = i < s.submitted;
        return { signal: s.commitment, signalSeq: s.seq, status: copiedIt ? "copied" : "skipped", reason: copiedIt ? null : s.skipReasons[i - s.submitted]!, at: iso(s.at + SWAP_DELAY) };
      });

    const balances: Record<string, bigint> = Object.fromEntries(assets.map((a) => [a.token, a.token === token.USDC ? usdc : (holding.get(a.token) ?? 0n)]));
    const policy: Policy = {
      leader: l.address,
      assets,
      venues: deployment.venues.map((v) => ({ pool: v.pool, tokens: v.tokens })),
      fundingAsset: token.USDC,
      maxTradeBps: 2_500,
      maxTradeUsd: units(MAX_TRADE_USD),
      maxDailyUsd: units(3_000),
      maxDailyTrades: 6,
      maxSlippageBps: 100,
      maxSignalAgeSecs: 300n,
      maxOracleAgeSecs: 900n,
      expiresAt: BigInt(Math.floor((now + fv.expiresInDays * DAY) / 1000)),
    };
    const net = fv.deposits.reduce((s, d) => s + units(d.usd), 0n) - fv.withdrawals.reduce((s, w) => s + units(w.usd), 0n);
    vaults.push({
      vault,
      leader: l.address,
      createdAt,
      state: {
        vault,
        owner: follower,
        config: { enclaveRegistry: deployment.contracts.enclaveRegistry, signalRegistry: deployment.contracts.signalRegistry, oracle: deployment.oracle },
        policy,
        paused: false,
        balances,
        recent,
      },
      positions,
      activity,
      summary: { vault, deposits, withdrawals, netDeposited: { [token.USDC]: net.toString() }, netDepositedUsd: net.toString(), historyComplete: true, since: iso(createdAt) },
      outcomes,
    });
  }

  // -- leader positions and swaps, now that every vault's amounts are final --------------------------
  for (const l of leaders) {
    const sum = (xs: Amounts[], k: keyof Amounts) => xs.reduce((a, x) => a + x[k], 0n);
    for (const t of tradesOf.get(l.id)!) {
      const e = t.entrySignal!;
      const asset = token[t.asset];
      if (t.closeSignal) t.closeSignal.amounts = e.amounts.map((a) => ({ amountIn: a.amountOut, amountOut: resultAfter(a.amountIn, t.resultBps!) }));
      const spent = sum(e.amounts, "amountIn");
      const bought = sum(e.amounts, "amountOut");
      const common = {
        id: `${l.address}:${asset}:${e.seq}`,
        leader: l.address,
        asset,
        fundingAsset: token.USDC,
        assetDecimals: 7,
        fundingDecimals: 7,
        openedAt: iso(e.at + SWAP_DELAY),
        complete: true,
        priced: true,
        spent: spent.toString(),
        bought: bought.toString(),
        avgEntryPrice: decimal((spent * ONE) / bought),
        poolFeeBps: POOL_FEE_BPS,
        vaults: e.submitted,
        exitedByWithdrawal: 0,
        exitedByOwner: 0,
        entries: [{ signalSeq: e.seq, at: iso(e.at + SWAP_DELAY), vaults: e.submitted, amountIn: spent.toString(), amountOut: bought.toString() }],
      };
      if (t.closeSignal) {
        const c = t.closeSignal;
        const received = sum(c.amounts, "amountOut");
        l.closed.push({
          ...common,
          state: "closed",
          closedAt: iso(c.at + SWAP_DELAY),
          sold: bought.toString(),
          received: received.toString(),
          avgExitPrice: decimal((received * ONE) / bought),
          holding: "0",
          currentPrice: null,
          currentValue: null,
          resultPct: (t.resultBps! / 100).toFixed(2),
          vaultsOpen: 0,
          endedBy: "signal",
          exits: [{ signalSeq: c.seq, at: iso(c.at + SWAP_DELAY), vaults: c.submitted, amountIn: bought.toString(), amountOut: received.toString() }],
        });
      } else {
        const current = priceUnits(t.asset);
        const value = (bought * current) / ONE;
        l.open.push({
          ...common,
          state: "open",
          sold: "0",
          received: "0",
          avgExitPrice: null,
          holding: bought.toString(),
          currentPrice: decimal(current),
          currentValue: value.toString(),
          resultPct: pctOf(value, spent),
          vaultsOpen: e.submitted,
          exits: [],
        });
        l.holdings[asset] = { vaults: (l.holdings[asset]?.vaults ?? 0) + e.submitted };
      }

      // Swaps: the first three vaults of each signal (the follower's first when it took part).
      const swapsOf = (s: DemoSignal, tokenIn: string, tokenOut: string): CopiedTrade[] =>
        s.amounts.slice(0, 3).map((a, i) => ({
          vault: s.vaults[i]!,
          signal: s.commitment,
          signalSeq: s.seq,
          leader: l.address,
          pool: s.pool,
          tokenIn,
          tokenOut,
          amountIn: a.amountIn.toString(),
          amountOut: a.amountOut.toString(),
          minOut: ((a.amountOut * 99n) / 100n).toString(),
          usdValue: (tokenIn === token.USDC ? a.amountIn : a.amountOut).toString(),
          tx: hex64(`tx/swap/${s.vaults[i]}/${s.seq}`),
          ledger: ledgerAt(s.at + SWAP_DELAY),
          at: iso(s.at + SWAP_DELAY),
        }));
      const swaps = [...swapsOf(e, token.USDC, asset), ...(t.closeSignal ? swapsOf(t.closeSignal, asset, token.USDC) : [])];
      (t.closeSignal ? l.publicTrades : l.ownTrades).push(...swaps);
    }
    const newest = (a: { at: string }, b: { at: string }) => Date.parse(b.at) - Date.parse(a.at);
    l.closed.sort((a, b) => Date.parse(b.closedAt!) - Date.parse(a.closedAt!));
    l.open.sort((a, b) => Date.parse(b.openedAt!) - Date.parse(a.openedAt!));
    l.publicTrades.sort(newest);
    l.ownTrades = [...l.ownTrades, ...l.publicTrades].sort(newest);

    // The leader's notebook: every signal's private details (made-up demo values).
    notes.set(
      l.address,
      l.signals.map((s) => ({
        commitment: s.commitment,
        kind: s.kind,
        base: symbolOfToken.get(s.asset) ?? "XLM",
        quote: "USDC",
        sizeBps: s.sizeBps,
        ...(s.takeProfit ? { takeProfit: s.takeProfit } : {}),
        ...(s.stopLoss ? { stopLoss: s.stopLoss } : {}),
        ...(s.entryRef ? { entryRef: s.entryRef } : {}),
        at: s.at,
        commitTx: s.tx,
      })),
    );
  }

  // -- applications: three waiting, the four listed leaders approved, one rejected ---------------------
  const app = (address: string, name: string, contact: string, style: string, status: Application["status"], createdDaysAgo: number, decidedDaysAgo: number | null): Application => ({
    address,
    name,
    contact,
    style,
    status,
    createdAt: iso(now - createdDaysAgo * DAY),
    decidedAt: decidedDaysAgo === null ? null : iso(now - decidedDaysAgo * DAY),
  });
  const listed = leaders.filter((l) => l.listed);
  const styleOf: Record<LeaderId, string> = {
    atlas: "Swing trades across XLM, BTC and ETH, held for a few days.",
    nova: "BTC and ETH trend entries, one or two a week.",
    kite: "Short AQUA and XLM momentum trades.",
    orion: "Slow EURC and XLM rotations, small sizes.",
    vega: "XLM and BTC swings.",
  };
  const applications: AdminApplications = {
    pending: [
      app(account("applicant/mira"), "Mira", "https://x.com/mira_trades", "Weekly XLM swing entries with a fixed exit plan.", "pending", 1.2, null),
      app(account("applicant/deniz"), "Deniz", "https://t.me/deniz_spot", "BTC and ETH breakouts, spot only, held for days.", "pending", 2.5, null),
      app(account("applicant/juno"), "Juno", "https://x.com/juno_rotations", "Rotates between EURC and XLM around macro news.", "pending", 4, null),
    ],
    decided: [
      app(account("applicant/rex"), "Rex", "https://t.me/rex_scalps", "Fast scalps, several trades an hour.", "rejected", 9, 8),
      ...listed.map((l, i) => app(l.address, l.name, `https://x.com/${l.id}_trades`, styleOf[l.id], "approved", 47 - i, 46 - i)),
    ],
    approved: listed.map((l) => l.address),
  };

  const wallets = new Map<string, Map<string, bigint>>([
    [
      follower,
      new Map([
        [token.USDC, units(2_450)],
        [token.XLM, units(1_180.5)],
      ]),
    ],
    [
      leaders[0]!.address,
      new Map([
        [token.USDC, units(12_000)],
        [token.XLM, units(5_000)],
      ]),
    ],
    [admin, new Map([[token.XLM, units(250)]])],
  ]);

  const health: RelayHealth = {
    ok: true,
    relayer,
    channels,
    maxInFlight: channels.length,
    enclave: {
      mode: "software",
      signing_key: Buffer.from(enclaveSigning).toString("hex"),
      signing_key_strkey: enclaveKp.publicKey(),
      encryption_key: Buffer.from(enclaveEncryption).toString("hex"),
    },
    contracts: deployment.contracts,
  };
  const index: IndexStatus = {
    ready: true,
    caughtUp: true,
    nextLedger: ledgerNow + 1,
    latestLedger: ledgerNow,
    oldestRetainedLedger: ledgerNow - (7 * 86_400) / LEDGER_SECS,
    historyFromLedger: ledgerAt(now - HISTORY_DAYS * DAY),
    gaps: [],
    snapshotAt: iso(now - 40_000),
    factoryVaults: vaults.length + otherVaults.length,
    signals: leaders.reduce((n, l) => n + l.signals.length, 0),
    swaps: leaders.reduce((n, l) => n + l.summary.copiedTrades, 0),
    lastError: null,
  };

  return {
    now,
    deployment,
    follower,
    admin,
    leaders,
    vaults,
    otherVaults,
    otherOwner,
    applications,
    wallets,
    signers,
    notes,
    identity,
    health,
    index,
    enclave: { signingKey: enclaveSigning, encryptionKey: enclaveEncryption },
    oracle,
    oracleDecimals: ORACLE_DECIMALS,
    pools,
    ledger: { sequence: ledgerNow, closeTime: Math.floor(now / 1000) },
    timelockSecs: 86_400,
  };
}

function countReasons(list: readonly OutcomeReason[]): Partial<Record<OutcomeReason, number>> {
  const out: Partial<Record<OutcomeReason, number>> = {};
  for (const r of list) out[r] = (out[r] ?? 0) + 1;
  return out;
}

// -- reading the dataset -------------------------------------------------------------------------

let built: DemoData | null = null;

/** The dataset, built on first use with the current time. */
export function demoData(): DemoData {
  built ??= buildDemoData(Date.now());
  return built;
}

/** The keypair a demo account signs with (the demo wallet's SEP-53 signatures); null for others. */
export function demoKeypair(d: DemoData, address: string): Keypair | null {
  const label = d.signers.get(address);
  return label ? keypairOf(label) : null;
}

/** The address each "View as" role connects as; null for a visitor. */
export function demoAddressFor(role: DemoRole, d: DemoData = demoData()): string | null {
  if (role === "follower") return d.follower;
  if (role === "leader") return d.leaders[0]!.address;
  if (role === "admin") return d.admin;
  return null;
}

/** A relay job as `GET /signals/:commitment` answers it; without the leader's token, no amounts or transactions. */
export function jobOf(s: DemoSignal, withAmounts: boolean): SignalJob {
  const results: VaultResult[] = s.vaults.map((vault, i): VaultResult => {
    if (i >= s.submitted) return { vault, status: "skipped", reason: s.skipReasons[i - s.submitted] ?? "other", attempts: 1 };
    const a = s.amounts[i];
    if (!withAmounts || !a) return { vault, status: "submitted", attempts: 1 };
    const [tokenIn, tokenOut] = s.kind === "entry" ? [s.funding, s.asset] : [s.asset, s.funding];
    return {
      vault,
      status: "submitted",
      attempts: 1,
      tx: hex64(`tx/swap/${vault}/${s.seq}`),
      tokenIn,
      tokenOut,
      amountIn: a.amountIn.toString(),
      amountOut: a.amountOut.toString(),
      minOut: ((a.amountOut * 99n) / 100n).toString(),
      ledger: s.ledger + 2,
      order: i,
    };
  });
  return { commitment: s.commitment, receivedAt: s.at - 4_000, status: "done", leader: s.leader, results, finishedAt: s.at + SWAP_DELAY };
}

/** A signal by commitment, from any leader. */
export function findSignal(d: DemoData, commitment: string): DemoSignal | null {
  for (const l of d.leaders) for (const s of l.signals) if (s.commitment === commitment) return s;
  return null;
}

/** `GET /leaders/:address`. `own` (the leader's token) adds the open trades' swaps and `holdings`. */
export function leaderDetail(l: DemoLeader, own: boolean): LeaderDetail & { holdings?: Holdings } {
  const recentSignals: LeaderSignal[] = l.signals.map((s) => ({
    commitment: s.commitment,
    seq: s.seq,
    committedAt: iso(s.at),
    ledger: s.ledger,
    tx: s.tx,
    vaults: { submitted: s.submitted, skipped: s.skipped, failed: 0, source: "relay" },
    reasons: s.reasons,
  }));
  return {
    ...l.summary,
    homeDomain: l.domain,
    verified: !!l.domain,
    signalsTotal: l.signals.length,
    listed: l.listed,
    recentSignals,
    recentTrades: (own ? l.ownTrades : l.publicTrades).slice(0, 25),
    ...(own ? { holdings: l.holdings } : {}),
  };
}
