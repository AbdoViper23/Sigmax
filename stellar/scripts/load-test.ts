/**
 * Load test: one leader, a fleet of Testnet vaults that follow it, and one signal sent to all of
 * them, with the fill price of every vault recorded.
 *
 *   pnpm load-test setup [--vaults 50] [--usdc 20]
 *       Create (or complete) the fleet: a leader, about one owner account per 10 vaults, each vault
 *       created through the factory and funded with `--usdc` test USDC. Safe to re-run: it picks up
 *       where it stopped and never creates a second vault for a slot that has one.
 *
 *   pnpm load-test run [--label baseline] [--kind entry|close|roundtrip] [--size-bps 5000] [--entry-ref <hex>]
 *       Needs the enclave and the agent running (as `pnpm demo` does). Seals a signal from the
 *       load-test leader, posts it to the relay, commits it, waits for the relay's job and writes a
 *       report to ~/.sigmax-loadtest/runs/. `roundtrip` (default) sends an entry, then a close of it.
 *       Never creates vaults. Skips and their reasons are results: nothing here is tuned to make
 *       every vault fill.
 *
 * State (keys of throwaway Testnet accounts, vault list) lives in ~/.sigmax-loadtest/state.json,
 * mode 600, outside the repo. Testnet only.
 *
 *   AGENT_URL           relay endpoint (default http://127.0.0.1:8788)
 *   SIGMAX_LOADTEST_DIR state directory (default ~/.sigmax-loadtest)
 *   USDC_SOURCE_POOL    Aquarius pool owners buy test USDC in (default: the busiest Testnet XLM/USDC
 *                       pool, not the demo venue)
 */

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  Chain,
  ChainError,
  isTransient,
  keypairSigner,
  policyToScVal,
  prepareSignal,
  symbolOf,
  USD,
  VAULT_PAGE,
  withRetry,
  type Deployment,
  type Policy,
  type SignalKind,
} from "@sigmax/stellar-client";
import { Address, Asset, Keypair, nativeToScVal, Operation, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

import { fmt, fundWithFriendbot, loadDeployment, sleep, submitClassic } from "./lib.js";
import { leaderSession, type LeaderSession } from "./lib/leader-session.js";

const DIR = process.env.SIGMAX_LOADTEST_DIR ?? join(homedir(), ".sigmax-loadtest");
const STATE_PATH = join(DIR, "state.json");
const RUNS_DIR = join(DIR, "runs");
const AGENT = process.env.AGENT_URL ?? "http://127.0.0.1:8788";
const USDC_SOURCE_POOL = process.env.USDC_SOURCE_POOL ?? "CAYBMZYJCOMMOHOGOGBK7ANIKF3JPZAL4D7SWAPVPHC4WBMOUT5DJN5B";
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const VAULTS_PER_OWNER = 10;
/**
 * Every transaction here is built with a 60 s time bound, so 75 s after it was sent it has either
 * landed or never will. A step whose outcome is unknown waits this long before it looks again.
 */
const SETTLE_MS = 75_000;
/** XLM an owner keeps for reserves and fees when it sells XLM for test USDC. */
const XLM_RESERVE = 150n * 10_000_000n;

// -- state ----------------------------------------------------------------------------------

interface Account {
  publicKey: string;
  /** Throwaway Testnet secret. Never printed. */
  secret: string;
  funded: boolean;
  trustline?: boolean;
}

type VaultStatus = "pending" | "creating" | "created" | "depositing" | "funded";

interface VaultEntry {
  index: number;
  owner: string;
  address?: string;
  status: VaultStatus;
  /** When a create or deposit whose outcome is not known yet was sent (ms since the epoch). */
  pendingSince?: number;
  /** USDC this vault is funded up to, base units. */
  target: string;
  /** USDC the vault held when setup marked it funded, base units. */
  funded?: string;
  createTx?: string;
  /** Set when the vault was found in the factory index instead of recorded at creation. */
  adopted?: boolean;
  depositTxs: string[];
}

interface TxRecord {
  kind: string;
  hash: string;
  at: string;
}

interface State {
  version: 1;
  createdAt: string;
  deployment: { network: string; vaultFactory: string; signalRegistry: string; vaultWasm?: string };
  /** Factory index length when the fleet was started; orphan scans start here. */
  scanFrom: number;
  leader: Account;
  owners: Account[];
  vaults: VaultEntry[];
  txs: TxRecord[];
  friendbotCalls: number;
  /** Latest entry signal `run` committed, for a later `--kind close`. */
  lastEntry?: { commitment: string; at: string; label: string };
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function loadState(): State | null {
  if (!existsSync(STATE_PATH)) return null;
  chmodSync(STATE_PATH, 0o600);
  return JSON.parse(readFileSync(STATE_PATH, "utf-8")) as State;
}

/** Write the state atomically (temp file, then rename), mode 600. */
function saveState(state: State): void {
  ensureDir(DIR);
  const tmp = `${STATE_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, STATE_PATH);
}

function checkDeployment(state: State, deployment: Deployment): void {
  if (state.deployment.vaultFactory !== deployment.contracts.vaultFactory || state.deployment.network !== deployment.network) {
    throw new Error(
      `${STATE_PATH} belongs to factory ${state.deployment.vaultFactory} on ${state.deployment.network}, ` +
        `not the deployment's ${deployment.contracts.vaultFactory}. Move the state file away to start a new fleet.`,
    );
  }
}

const newAccount = (): Account => {
  const kp = Keypair.random();
  return { publicKey: kp.publicKey(), secret: kp.secret(), funded: false };
};
const keypairOf = (a: Account) => Keypair.fromSecret(a.secret);

// -- arguments and errors -------------------------------------------------------------------

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value`);
  return v;
}

function intFlag(args: string[], name: string, fallback: number, min: number, max: number): number {
  const raw = flag(args, name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
}

/** A decimal amount ("20", "12.5") in 7-decimal base units. */
function parseAmount(s: string, decimals = 7): bigint {
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`not an amount: ${s}`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`at most ${decimals} decimals: ${s}`);
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A failure worth trying again: a dropped connection, a rate limit, or a transaction whose fate is unknown. */
function retryable(e: unknown): boolean {
  if (isTransient(e)) return true;
  const status = (e as { response?: { status?: number } })?.response?.status;
  if (status !== undefined && [429, 500, 502, 503, 504].includes(status)) return true;
  return /HTTP (429|5\d\d)|rate.?limit|too many requests|TRY_AGAIN_LATER|NOT_FOUND|timed? ?out|socket hang up|ECONNRESET|transaction [0-9a-f]{64} FAILED/i.test(
    messageOf(e),
  );
}

/** Run a step again after a retryable failure, backing off up to a minute between tries. */
async function retrying<T>(label: string, step: () => Promise<T>, attempts = 8): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await step();
    } catch (e) {
      if (i >= attempts || !retryable(e)) throw e;
      const wait = Math.min(60_000, 5_000 * 2 ** (i - 1));
      console.log(`  ${label}: ${messageOf(e).slice(0, 160)}; trying again in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

/** One at a time: vault addresses come from the factory's counter, so two creates in one ledger collide. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(f: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise((r) => (release = r));
    await prev;
    try {
      return await f();
    } finally {
      release();
    }
  }
}

// -- setup ----------------------------------------------------------------------------------

function vaultPolicy(deployment: Deployment, leader: string): Policy {
  const usdc = deployment.assets.USDC!;
  const xlm = deployment.assets.XLM!;
  const venue = deployment.venues[0]!;
  return {
    leader,
    assets: [
      { token: usdc.token, symbol: "USDC", decimals: usdc.decimals },
      { token: xlm.token, symbol: "XLM", decimals: xlm.decimals },
    ],
    venues: [{ pool: venue.pool, tokens: venue.tokens }],
    fundingAsset: usdc.token,
    maxTradeBps: 10_000,
    maxTradeUsd: 50n * USD,
    // Vaults are reused across runs, so the daily limits leave room for several.
    maxDailyUsd: 1_000n * USD,
    maxDailyTrades: 50,
    maxSlippageBps: 500,
    maxSignalAgeSecs: 3_600n,
    maxOracleAgeSecs: 900n,
    expiresAt: BigInt(Math.floor(Date.now() / 1000)) + 30n * 86_400n,
  };
}

async function setup(args: string[]): Promise<void> {
  const want = intFlag(args, "vaults", 50, 1, 500);
  const usdcTarget = parseAmount(flag(args, "usdc") ?? "20");
  if (usdcTarget <= 0n) throw new Error("--usdc must be positive");
  const deployment = loadDeployment();
  const chain = new Chain(deployment);
  const usdc = deployment.assets.USDC!;
  const xlm = deployment.assets.XLM!;
  const txsBefore = { count: 0 };

  ensureDir(DIR);
  let state = loadState();
  if (state) {
    checkDeployment(state, deployment);
    console.log(`resuming the fleet in ${STATE_PATH}`);
  } else {
    state = {
      version: 1,
      createdAt: new Date().toISOString(),
      deployment: {
        network: deployment.network,
        vaultFactory: deployment.contracts.vaultFactory,
        signalRegistry: deployment.contracts.signalRegistry,
        vaultWasm: deployment.wasm?.vault,
      },
      scanFrom: await withRetry(() => chain.vaultCount()),
      leader: newAccount(),
      owners: [],
      vaults: [],
      txs: [],
      friendbotCalls: 0,
    };
    saveState(state);
    console.log(`new fleet in ${STATE_PATH}`);
  }
  const s = state;
  txsBefore.count = s.txs.length;
  const friendbotBefore = s.friendbotCalls;
  const record = (kind: string, hash: string) => {
    s.txs.push({ kind, hash, at: new Date().toISOString() });
    saveState(s);
  };

  // Plan the slots. Vault i belongs to owner floor(i / 10), so a later, larger --vaults extends cleanly.
  for (let i = s.vaults.length; i < want; i++) {
    const o = Math.floor(i / VAULTS_PER_OWNER);
    while (s.owners.length <= o) s.owners.push(newAccount());
    s.vaults.push({ index: i, owner: s.owners[o]!.publicKey, status: "pending", target: usdcTarget.toString(), depositTxs: [] });
  }
  saveState(s);
  if (s.vaults.length > want) console.log(`the fleet already has ${s.vaults.length} slots; setup never shrinks it`);
  console.log(`leader ${s.leader.publicKey}; ${s.owners.length} owners; ${s.vaults.length} vault slots`);

  const friendbot = async (a: Account, label: string) => {
    if (a.funded) return;
    await retrying(`friendbot ${label}`, () => fundWithFriendbot(a.publicKey));
    a.funded = true;
    s.friendbotCalls++;
    saveState(s);
    console.log(`${label} ${a.publicKey} funded by friendbot`);
  };
  await friendbot(s.leader, "leader");

  /** Adopt vaults in the factory index that follow the leader but are not in the state (a create whose answer was lost). */
  const adoptOrphans = async (ownerFilter?: string) => {
    const count = await withRetry(() => chain.vaultCount());
    const known = new Set(s.vaults.map((v) => v.address).filter(Boolean));
    for (let start = s.scanFrom; start < count; start += VAULT_PAGE) {
      const page = await withRetry(() => chain.vaultPage(start));
      for (const addr of page) {
        if (known.has(addr)) continue;
        let leader: string;
        let owner: string;
        try {
          leader = (await chain.vaultPolicy(addr)).leader;
          if (leader !== s.leader.publicKey) continue;
          owner = scValToNative(await chain.read(addr, "owner")) as string;
        } catch (e) {
          if (retryable(e)) throw e;
          continue;
        }
        if (ownerFilter && owner !== ownerFilter) continue;
        const slot =
          s.vaults.find((v) => !v.address && v.owner === owner && v.status === "creating") ??
          s.vaults.find((v) => !v.address && v.owner === owner);
        if (!slot) {
          console.log(`  WARNING: vault ${addr} follows the load-test leader but has no free slot; runs will trade it too`);
          continue;
        }
        slot.address = addr;
        slot.status = "created";
        slot.adopted = true;
        slot.pendingSince = undefined;
        known.add(addr);
        saveState(s);
        console.log(`  vault ${slot.index}: adopted ${addr} from the factory index`);
      }
    }
  };

  const waitSettled = async (since?: number) => {
    const left = (since ?? 0) + SETTLE_MS - Date.now();
    if (left > 0) {
      console.log(`  waiting ${Math.ceil(left / 1000)}s for an earlier transaction to settle`);
      await sleep(left);
    }
  };

  // A create cut off by a crash may have landed: let it settle, then adopt what it made.
  const unsure = s.vaults.filter((v) => v.status === "creating" && !v.address);
  if (unsure.length > 0) {
    await waitSettled(Math.max(...unsure.map((v) => v.pendingSince ?? 0)));
  }
  await retrying("factory scan", () => adoptOrphans());

  const sourcePool = await retrying("source pool", () => chain.poolState(USDC_SOURCE_POOL));
  const usdcIdx = sourcePool.tokens.indexOf(usdc.token);
  const xlmIdx = sourcePool.tokens.indexOf(xlm.token);
  if (usdcIdx < 0 || xlmIdx < 0) throw new Error(`${USDC_SOURCE_POOL} is not an XLM/USDC pool`);

  const createLock = new Mutex();
  const policy = () => vaultPolicy(deployment, s.leader.publicKey);

  /** Owner account ready: funded, USDC trustline, enough USDC for its vaults still to fund. */
  const prepareOwner = async (a: Account, label: string, vaults: VaultEntry[]) => {
    await friendbot(a, label);
    if (!a.trustline) {
      const hash = await retrying(`${label} trustline`, () =>
        submitClassic(chain, keypairOf(a), [Operation.changeTrust({ asset: new Asset(usdc.code, usdc.issuer!) })]),
      );
      a.trustline = true;
      record("trustline", hash);
      console.log(`${label}: USDC trustline (${EXPLORER}${hash})`);
    }
    let needed = 0n;
    for (const v of vaults) {
      if (v.status === "funded") continue;
      const held = v.address ? await retrying(`${label} vault balance`, () => chain.tokenBalance(usdc.token, v.address!)) : 0n;
      if (held < BigInt(v.target)) needed += BigInt(v.target) - held;
    }
    for (let round = 1; ; round++) {
      const have = await retrying(`${label} USDC balance`, () => chain.tokenBalance(usdc.token, a.publicKey));
      if (have >= needed) return;
      if (round > 3) throw new Error(`${label} still holds ${fmt(have)} USDC of ${fmt(needed)} after buying`);
      const shortfall = needed - have;
      const probe = 1_000n * 10_000_000n;
      const quote = await retrying(`${label} quote`, () => chain.estimateSwap(USDC_SOURCE_POOL, xlmIdx, usdcIdx, probe));
      if (quote <= 0n) throw new Error(`${USDC_SOURCE_POOL} quotes no USDC for XLM`);
      // 5% over the quote plus 1 XLM, for price impact and rounding.
      const xlmIn = (shortfall * probe * 105n) / (quote * 100n) + 10_000_000n;
      const xlmHeld = await retrying(`${label} XLM balance`, () => chain.tokenBalance(xlm.token, a.publicKey));
      if (xlmIn > xlmHeld - XLM_RESERVE) {
        throw new Error(`${label} needs ${fmt(xlmIn)} XLM to buy ${fmt(shortfall)} USDC but holds ${fmt(xlmHeld)}; use a smaller --usdc`);
      }
      const sent = await retrying(`${label} buy USDC`, () =>
        chain.invoke(a.publicKey, keypairSigner(keypairOf(a)), USDC_SOURCE_POOL, "swap", [
          new Address(a.publicKey).toScVal(),
          xdr.ScVal.scvU32(xlmIdx),
          xdr.ScVal.scvU32(usdcIdx),
          nativeToScVal(xlmIn, { type: "u128" }),
          nativeToScVal(1n, { type: "u128" }),
        ]),
      );
      record("buy-usdc", sent.hash);
      console.log(`${label}: sold ${fmt(xlmIn)} XLM for test USDC (${EXPLORER}${sent.hash})`);
    }
  };

  const createVault = async (a: Account, v: VaultEntry) => {
    if (v.address) return;
    if (v.status === "creating") {
      await waitSettled(v.pendingSince);
      await adoptOrphans(a.publicKey);
      if (v.address) return;
    }
    await createLock.run(async () => {
      v.status = "creating";
      v.pendingSince = Date.now();
      saveState(s);
      let sent;
      try {
        sent = await chain.invoke(a.publicKey, keypairSigner(keypairOf(a)), deployment.contracts.vaultFactory, "create_vault", [
          new Address(a.publicKey).toScVal(),
          policyToScVal(policy()),
        ]);
      } catch (e) {
        // A failed simulation sent nothing, and a FAILED transaction is final: the slot is free again.
        if (e instanceof ChainError && /simulation failed| FAILED/.test(e.message)) {
          v.status = "pending";
          v.pendingSince = undefined;
          saveState(s);
        }
        throw e;
      }
      v.address = scValToNative(sent.returnValue!) as string;
      v.createTx = sent.hash;
      v.status = "created";
      v.pendingSince = undefined;
      record("create-vault", sent.hash);
      console.log(`vault ${v.index}: ${v.address} created (${EXPLORER}${sent.hash})`);
    });
  };

  const fundVault = async (a: Account, label: string, v: VaultEntry) => {
    if (v.status === "funded") return;
    if (v.status === "depositing") await waitSettled(v.pendingSince);
    const vault = v.address!;
    const held = await chain.tokenBalance(usdc.token, vault);
    const target = BigInt(v.target);
    if (held < target) {
      const amount = target - held;
      const own = await chain.tokenBalance(usdc.token, a.publicKey);
      if (own < amount) await prepareOwner(a, label, s.vaults.filter((x) => x.owner === a.publicKey));
      v.status = "depositing";
      v.pendingSince = Date.now();
      saveState(s);
      let sent;
      try {
        sent = await chain.invoke(a.publicKey, keypairSigner(keypairOf(a)), vault, "deposit", [
          new Address(a.publicKey).toScVal(),
          new Address(usdc.token).toScVal(),
          nativeToScVal(amount, { type: "i128" }),
        ]);
      } catch (e) {
        if (e instanceof ChainError && /simulation failed| FAILED/.test(e.message)) {
          v.status = "created";
          v.pendingSince = undefined;
          saveState(s);
        }
        throw e;
      }
      v.depositTxs.push(sent.hash);
      record("deposit", sent.hash);
      console.log(`vault ${v.index}: deposited ${fmt(amount)} USDC (${EXPLORER}${sent.hash})`);
    }
    v.funded = (await chain.tokenBalance(usdc.token, vault)).toString();
    v.status = "funded";
    v.pendingSince = undefined;
    saveState(s);
  };

  const workers = s.owners.map(async (a, o) => {
    const label = `owner ${o}`;
    const mine = s.vaults.filter((v) => v.owner === a.publicKey);
    if (mine.every((v) => v.status === "funded")) return;
    await prepareOwner(a, label, mine);
    for (const v of mine) {
      await retrying(`vault ${v.index} create`, () => createVault(a, v));
      await retrying(`vault ${v.index} deposit`, () => fundVault(a, label, v));
    }
  });
  const outcomes = await Promise.allSettled(workers);
  const failures = outcomes.flatMap((r, o) => (r.status === "rejected" ? [`owner ${o}: ${messageOf(r.reason)}`] : []));

  const funded = s.vaults.filter((v) => v.status === "funded");
  const total = funded.reduce((sum, v) => sum + BigInt(v.funded ?? "0"), 0n);
  console.log(`
fleet: ${funded.length} of ${s.vaults.length} vaults funded, ${fmt(total)} USDC in them
transactions: ${s.txs.length - txsBefore.count} this run, ${s.txs.length} in all; friendbot calls: ${s.friendbotCalls - friendbotBefore} this run, ${s.friendbotCalls} in all
state: ${STATE_PATH}`);
  if (failures.length > 0) {
    for (const f of failures) console.error(`  ${f}`);
    throw new Error("setup is incomplete; run it again to continue");
  }
}

// -- run: report model ----------------------------------------------------------------------

/** One vault result as the agent's `GET /signals/:commitment` returns it to the job's leader (its session token). */
export interface JobResult {
  vault: string;
  status: "submitted" | "skipped" | "failed";
  /** A fixed reason code (`agent/src/outcomes.ts`), null for a submitted swap. */
  reason?: string | null;
  attempts?: number;
  tx?: string;
  tokenIn?: string;
  tokenOut?: string;
  amountIn?: string;
  minOut?: string;
  amountOut?: string;
  ledger?: number;
  /** Position in the run's submission order, from 0. */
  order?: number;
  /** Channel account that submitted the swap; absent when the relayer's own account did. */
  channel?: string;
}

/** How the relay's last run of a signal reached its vaults (the agent's `FanOut`). */
export interface JobFanOut {
  /** False when `/plan` failed and the relay authorized every vault in turn. */
  planned: boolean;
  planError?: string;
  /** Per `/plan` request, the budget per pool in base units of the input token; empty while no vault copied. */
  budgets: Record<string, string>[];
  /** Vaults `/plan` skipped, by reason code. */
  planSkips: Record<string, number>;
  maxInFlight: number;
}

export interface Job {
  commitment: string;
  status: string;
  leader?: string;
  error?: string;
  results: JobResult[];
  fanOut?: JobFanOut;
}

/** What the chain says about one fill, from `getTransaction`. */
export interface FillInfo {
  ledger: number;
  closeTime: number;
  amountOut?: string;
}

export interface MarketSnapshot {
  at: string;
  ledger: number;
  /** Pool reserves by ticker, base units. */
  reserves: Record<string, string>;
  /** USDC per XLM in the pool (reserves only, before fee). */
  poolPrice: number;
  /** USDC per XLM from Reflector: XLM price / USDC price. */
  oraclePrice: number;
  oracleTimestamp: number;
  /** (pool - oracle) / oracle, in bps. */
  poolDeviationBps: number;
}

export interface VaultRow {
  index: number | null;
  vault: string;
  /** `missing`: in the state file but not in the relay's job. */
  status: "submitted" | "skipped" | "failed" | "missing";
  reason?: string;
  attempts?: number;
  side?: "buy" | "sell";
  tokenIn?: string;
  tokenOut?: string;
  amountIn?: string;
  minOut?: string;
  amountOut?: string;
  /** USDC per XLM actually paid or received. */
  price?: number;
  /** USDC per XLM at `minOut`: the worst fill the authorization accepted. */
  limitPrice?: number;
  /** (price - oracle) / oracle, bps, signed. */
  deviationBps?: number;
  /** Deviation as a cost to the vault: positive means worse than the oracle (paid more, or received less). */
  costBps?: number;
  tx?: string;
  ledger?: number;
  closeTime?: number;
  secsFromCommit?: number;
  /** Position in the relay's submission order, from 0. */
  order?: number;
  /** Channel account that submitted the swap. */
  channel?: string;
}

export interface SignalReport {
  kind: SignalKind;
  commitment: string;
  sizeBps: number;
  entryRef?: string;
  error?: string;
  jobStatus?: string;
  jobError?: string;
  reposted: boolean;
  timedOut: boolean;
  commitTx?: string;
  commitLedger?: number;
  commitTime?: number;
  wallSecs?: number;
  vaultsInState: number;
  resultsInJob: number;
  submitted: number;
  skipped: number;
  failed: number;
  missing: number;
  skipReasons: Record<string, number>;
  failReasons: Record<string, number>;
  firstFillSecs?: number;
  lastFillSecs?: number;
  firstFillLedger?: number;
  lastFillLedger?: number;
  /** Ledgers from the first fill to the last, both counted. */
  ledgersSpanned?: number;
  /** Total input of the submitted swaps by ticker, base units. */
  totalIn: Record<string, string>;
  totalOut: Record<string, string>;
  /** Volume-weighted fill price, USDC per XLM. */
  averagePrice?: number;
  minPrice?: number;
  maxPrice?: number;
  medianCostBps?: number;
  maxCostBps?: number;
  before?: MarketSnapshot;
  after?: MarketSnapshot;
  /** How the relay planned and submitted the signal; absent when the job says nothing of it. */
  fanOut?: JobFanOut;
  vaults: VaultRow[];
  /** Results for vaults that follow the leader but are not in the state file. */
  strangers: JobResult[];
}

export interface RunReport {
  label: string;
  startedAt: string;
  finishedAt?: string;
  kind: "entry" | "close" | "roundtrip";
  network: string;
  vaultFactory: string;
  pool: string;
  leader: string;
  relayer?: string;
  /** Channel accounts the agent submits swaps from; empty when the relayer's account does. */
  channels?: string[];
  enclaveSigningKey?: string;
  agentUrl: string;
  gitCommit?: string;
  vaultCount: number;
  signals: SignalReport[];
}

/** Group reasons that differ only in their numbers. */
export const reasonKey = (reason: string) =>
  reason
    .replace(/\b[0-9a-f]{16,}\b/gi, "<hex>")
    .replace(/\b[CG][A-Z2-7]{55}\b/g, "<addr>")
    .replace(/\b[A-Za-z0-9+/]{40,}={0,2}/g, "<xdr>")
    .replace(/\d+(\.\d+)?/g, "#")
    .replace(/\s+/g, " ")
    .slice(0, 160);

const median = (xs: number[]) => {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const units = (amount: bigint | string, decimals: number) => Number(BigInt(amount)) / 10 ** decimals;

/**
 * Build one signal's report from the relay's job, the fills read back from the chain and the
 * market around the signal. Pure: no I/O.
 */
export function buildSignalReport(input: {
  deployment: Deployment;
  kind: SignalKind;
  commitment: string;
  sizeBps: number;
  entryRef?: string;
  stateVaults: { index: number; address: string }[];
  job?: Job;
  reposted: boolean;
  timedOut: boolean;
  fills: Record<string, FillInfo>;
  commit?: { tx: string; ledger: number; closeTime: number };
  before?: MarketSnapshot;
  after?: MarketSnapshot;
  wallSecs?: number;
  error?: string;
}): SignalReport {
  const { deployment, job, fills, commit, before } = input;
  const usdc = deployment.assets.USDC!;
  const xlm = deployment.assets.XLM!;
  const tick = (token?: string) => (token ? (symbolOf(deployment, token) ?? token) : undefined);
  const byVault = new Map((job?.results ?? []).map((r) => [r.vault, r]));
  const inState = new Set(input.stateVaults.map((v) => v.address));

  const rows: VaultRow[] = input.stateVaults.map(({ index, address }) => {
    const r = byVault.get(address);
    if (!r) return { index, vault: address, status: "missing", reason: job ? "not in the relay's job" : "no job" };
    const row: VaultRow = {
      index,
      vault: address,
      status: r.status,
      reason: r.reason ?? undefined,
      attempts: r.attempts,
      tokenIn: tick(r.tokenIn),
      tokenOut: tick(r.tokenOut),
      amountIn: r.amountIn,
      minOut: r.minOut,
      tx: r.tx,
      order: r.order,
      channel: r.channel,
    };
    if (r.status !== "submitted") return row;
    const fill = r.tx ? fills[r.tx] : undefined;
    row.amountOut = r.amountOut ?? fill?.amountOut;
    row.ledger = r.ledger ?? fill?.ledger;
    row.closeTime = fill?.closeTime;
    if (row.closeTime !== undefined && commit) row.secsFromCommit = row.closeTime - commit.closeTime;
    const buy = r.tokenIn === usdc.token && r.tokenOut === xlm.token;
    const sell = r.tokenIn === xlm.token && r.tokenOut === usdc.token;
    if (buy || sell) {
      row.side = buy ? "buy" : "sell";
      const priceOf = (inAmt: string, outAmt: string) =>
        buy ? units(inAmt, usdc.decimals) / units(outAmt, xlm.decimals) : units(outAmt, usdc.decimals) / units(inAmt, xlm.decimals);
      if (r.amountIn && row.amountOut && BigInt(row.amountOut) > 0n) row.price = priceOf(r.amountIn, row.amountOut);
      if (r.amountIn && r.minOut && BigInt(r.minOut) > 0n) row.limitPrice = priceOf(r.amountIn, r.minOut);
      if (row.price !== undefined && before) {
        row.deviationBps = ((row.price - before.oraclePrice) / before.oraclePrice) * 10_000;
        row.costBps = buy ? row.deviationBps : -row.deviationBps;
      }
    }
    return row;
  });

  const submitted = rows.filter((r) => r.status === "submitted");
  const histogram = (status: VaultRow["status"]) => {
    const h: Record<string, number> = {};
    for (const r of rows) if (r.status === status) h[reasonKey(r.reason ?? "?")] = (h[reasonKey(r.reason ?? "?")] ?? 0) + 1;
    return Object.fromEntries(Object.entries(h).sort((a, b) => b[1] - a[1]));
  };
  const sum = (pick: (r: VaultRow) => [string | undefined, string | undefined]) => {
    const t: Record<string, bigint> = {};
    for (const r of submitted) {
      const [token, amount] = pick(r);
      if (token && amount) t[token] = (t[token] ?? 0n) + BigInt(amount);
    }
    return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.toString()]));
  };
  const ledgers = submitted.map((r) => r.ledger).filter((l): l is number => l !== undefined);
  const secs = submitted.map((r) => r.secsFromCommit).filter((x): x is number => x !== undefined);
  const priced = submitted.filter((r) => r.price !== undefined);
  const costs = priced.map((r) => r.costBps).filter((x): x is number => x !== undefined);
  // Volume-weighted price: total USDC over total XLM across the fills.
  let usdcSum = 0;
  let xlmSum = 0;
  for (const r of priced) {
    const usdcAmt = r.side === "buy" ? r.amountIn! : r.amountOut!;
    const xlmAmt = r.side === "buy" ? r.amountOut! : r.amountIn!;
    usdcSum += units(usdcAmt, usdc.decimals);
    xlmSum += units(xlmAmt, xlm.decimals);
  }

  return {
    kind: input.kind,
    commitment: input.commitment,
    sizeBps: input.sizeBps,
    entryRef: input.entryRef,
    error: input.error,
    jobStatus: job?.status,
    jobError: job?.error,
    reposted: input.reposted,
    timedOut: input.timedOut,
    commitTx: commit?.tx,
    commitLedger: commit?.ledger,
    commitTime: commit?.closeTime,
    wallSecs: input.wallSecs,
    vaultsInState: rows.length,
    resultsInJob: job?.results.length ?? 0,
    submitted: submitted.length,
    skipped: rows.filter((r) => r.status === "skipped").length,
    failed: rows.filter((r) => r.status === "failed").length,
    missing: rows.filter((r) => r.status === "missing").length,
    skipReasons: histogram("skipped"),
    failReasons: histogram("failed"),
    firstFillSecs: secs.length ? Math.min(...secs) : undefined,
    lastFillSecs: secs.length ? Math.max(...secs) : undefined,
    firstFillLedger: ledgers.length ? Math.min(...ledgers) : undefined,
    lastFillLedger: ledgers.length ? Math.max(...ledgers) : undefined,
    ledgersSpanned: ledgers.length ? Math.max(...ledgers) - Math.min(...ledgers) + 1 : undefined,
    totalIn: sum((r) => [r.tokenIn, r.amountIn]),
    totalOut: sum((r) => [r.tokenOut, r.amountOut]),
    averagePrice: xlmSum > 0 ? usdcSum / xlmSum : undefined,
    minPrice: priced.length ? Math.min(...priced.map((r) => r.price!)) : undefined,
    maxPrice: priced.length ? Math.max(...priced.map((r) => r.price!)) : undefined,
    medianCostBps: median(costs),
    maxCostBps: costs.length ? Math.max(...costs) : undefined,
    before: input.before,
    after: input.after,
    fanOut: job?.fanOut,
    vaults: rows,
    strangers: (job?.results ?? []).filter((r) => !inState.has(r.vault)),
  };
}

const short = (s?: string, n = 8) => (s ? `${s.slice(0, n)}…` : "");
const num = (x: number | undefined, digits: number) => (x === undefined ? "" : x.toFixed(digits));
const amt = (s?: string) => (s === undefined ? "" : fmt(BigInt(s)));
const cell = (s: string, max = 200) => {
  const one = s.replace(/\s+/g, " ").replace(/\|/g, "\\|");
  return one.length > max ? `${one.slice(0, max)}…` : one;
};
const totals = (t: Record<string, string>) =>
  Object.entries(t)
    .map(([k, v]) => `${fmt(BigInt(v))} ${k}`)
    .join(", ") || "0";

/** The plan row: budget and skips from `/plan`, or why it failed, and the swaps in flight. */
function fanOutSummary(f?: JobFanOut): string {
  if (!f) return "not reported";
  const inFlight = `at most ${f.maxInFlight} swap${f.maxInFlight === 1 ? "" : "s"} in flight`;
  if (!f.planned) return `/plan failed (${f.planError ?? "?"}); vaults authorized in factory order, ${inFlight}`;
  const budgets = f.budgets
    .map((b) => Object.entries(b).map(([pool, amount]) => `${fmt(BigInt(amount))} on ${short(pool, 8)}`).join(", ") || "none")
    .join(" | ") || "none";
  const skips = Object.entries(f.planSkips).map(([k, v]) => `${v}× ${k}`).join("; ") || "none";
  return `budget ${budgets}; skipped by the plan: ${skips}; shuffled order, ${inFlight}`;
}

function market(m?: MarketSnapshot): string {
  if (!m) return "not read";
  const r = Object.entries(m.reserves)
    .map(([k, v]) => `${fmt(BigInt(v))} ${k}`)
    .join(" / ");
  return `${r}; pool ${m.poolPrice.toFixed(6)}, oracle ${m.oraclePrice.toFixed(6)} USDC/XLM (pool ${m.poolDeviationBps.toFixed(0)} bps off); ledger ${m.ledger}`;
}

/** The Markdown summary: a table per signal, then the per-vault table. */
export function renderMarkdown(report: RunReport): string {
  const out: string[] = [];
  out.push(`# Sigmax load test: ${report.label}`, "");
  out.push(
    `Started ${report.startedAt}, finished ${report.finishedAt ?? "?"}. ${report.network}, factory \`${report.vaultFactory}\`, ` +
      `pool \`${report.pool}\`. ${report.vaultCount} vaults, leader \`${report.leader}\`, relayer \`${report.relayer ?? "?"}\`` +
      `${report.channels?.length ? ` with ${report.channels.length} channel accounts` : ""}` +
      `${report.gitCommit ? `, code ${report.gitCommit}` : ""}.`,
    "",
    "Prices are USDC per XLM. Cost is the fill against the Reflector price read just before the commit, in bps: " +
      "positive means worse for the vault (paid more on a buy, received less on a sell). Times are ledger close " +
      "times, counted from the commit transaction's ledger.",
    "",
  );
  for (const sig of report.signals) {
    out.push(`## ${sig.kind} signal \`${short(sig.commitment, 16)}\``, "");
    const rows: [string, string][] = [
      ["Size", `${sig.sizeBps} bps`],
      ["Job", `${sig.jobStatus ?? "none"}${sig.jobError ? ` (${sig.jobError})` : ""}${sig.reposted ? ", re-posted once" : ""}${sig.timedOut ? ", timed out" : ""}`],
      ...(sig.error ? ([["Error", sig.error]] as [string, string][]) : []),
      ["Commit", sig.commitTx ? `ledger ${sig.commitLedger}, [${short(sig.commitTx, 8)}](${EXPLORER}${sig.commitTx})` : "not committed"],
      ["Vaults", `${sig.vaultsInState} in the fleet, ${sig.resultsInJob} results in the job`],
      ["Submitted / skipped / failed / missing", `${sig.submitted} / ${sig.skipped} / ${sig.failed} / ${sig.missing}`],
      ["Plan", fanOutSummary(sig.fanOut)],
      ["Skip reasons", Object.entries(sig.skipReasons).map(([k, v]) => `${v}× ${k}`).join("; ") || "none"],
      ["Fail reasons", Object.entries(sig.failReasons).map(([k, v]) => `${v}× ${k}`).join("; ") || "none"],
      ["Commit to first fill", sig.firstFillSecs === undefined ? "" : `${sig.firstFillSecs} s (ledger ${sig.firstFillLedger})`],
      ["Commit to last fill", sig.lastFillSecs === undefined ? "" : `${sig.lastFillSecs} s (ledger ${sig.lastFillLedger})`],
      ["Ledgers spanned by fills", sig.ledgersSpanned === undefined ? "" : String(sig.ledgersSpanned)],
      ["Wall time, commit to job end", sig.wallSecs === undefined ? "" : `${sig.wallSecs.toFixed(0)} s`],
      ["Total in", totals(sig.totalIn)],
      ["Total out", totals(sig.totalOut)],
      ["Average fill price", num(sig.averagePrice, 6)],
      ["Fill price range", sig.minPrice === undefined ? "" : `${num(sig.minPrice, 6)} to ${num(sig.maxPrice, 6)}`],
      ["Cost vs oracle, median / worst", sig.medianCostBps === undefined ? "" : `${num(sig.medianCostBps, 1)} / ${num(sig.maxCostBps, 1)} bps`],
      ["Market before", market(sig.before)],
      ["Market after", market(sig.after)],
    ];
    if (sig.strangers.length > 0) rows.push(["Other vaults in the job", String(sig.strangers.length)]);
    out.push("| Metric | Value |", "| --- | --- |", ...rows.map(([k, v]) => `| ${k} | ${cell(v)} |`), "");

    out.push(`### Per vault (${sig.kind})`, "");
    out.push("| # | Vault | Status | Order | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Channel | Tx or reason |");
    out.push("| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |");
    for (const r of sig.vaults) {
      const detail = r.status === "submitted" && r.tx ? `[${short(r.tx, 8)}](${EXPLORER}${r.tx})` : cell(r.reason ?? "");
      out.push(
        `| ${r.index ?? ""} | \`${short(r.vault, 10)}\` | ${r.status} | ${r.order ?? ""} | ${r.amountIn ? `${amt(r.amountIn)} ${r.tokenIn ?? ""}` : ""} | ` +
          `${r.minOut ? `${amt(r.minOut)} ${r.tokenOut ?? ""}` : ""} | ${r.amountOut ? `${amt(r.amountOut)} ${r.tokenOut ?? ""}` : ""} | ${num(r.price, 6)} | ${num(r.costBps, 1)} | ` +
          `${r.ledger ?? ""} | ${r.secsFromCommit ?? ""} | ${r.attempts ?? ""} | ${r.channel ? `\`${short(r.channel, 8)}\`` : ""} | ${detail} |`,
      );
    }
    out.push("");
  }
  return out.join("\n");
}

// -- run: I/O -------------------------------------------------------------------------------

async function agent<T>(path: string, body?: unknown): Promise<T> {
  const res = await withRetry(() =>
    fetch(`${AGENT}${path}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(`agent ${path}: ${json.error ?? res.status}`);
  return json;
}

const FINISHED = new Set(["done", "partial", "failed"]);

async function waitForJob(session: LeaderSession, commitment: string, timeoutMs: number, label: string): Promise<{ job?: Job; timedOut: boolean }> {
  const deadline = Date.now() + timeoutMs;
  let job: Job | undefined;
  let lastPrint = 0;
  while (Date.now() < deadline) {
    try {
      job = await session.readJob<Job>(commitment);
    } catch (e) {
      console.log(`  ${label}: ${messageOf(e)}`);
    }
    if (job && FINISHED.has(job.status)) return { job, timedOut: false };
    if (Date.now() - lastPrint > 30_000) {
      lastPrint = Date.now();
      console.log(`  ${label}: ${job?.status ?? "?"}, ${job?.results.length ?? 0} vaults done`);
    }
    await sleep(3_000);
  }
  return { job, timedOut: true };
}

async function snapshot(chain: Chain): Promise<MarketSnapshot> {
  const d = chain.deployment;
  const usdc = d.assets.USDC!;
  const xlm = d.assets.XLM!;
  const [pool, oracle, latest] = await Promise.all([
    chain.poolState(d.venues[0]!.pool),
    chain.oracleState(["USDC", "XLM"]),
    chain.latestLedger(),
  ]);
  const reserveOf = (token: string) => pool.reserves[pool.tokens.indexOf(token)]!;
  const poolPrice = units(reserveOf(usdc.token), usdc.decimals) / units(reserveOf(xlm.token), xlm.decimals);
  const pu = oracle.prices.USDC;
  const px = oracle.prices.XLM;
  if (!pu || !px) throw new Error("Reflector has no USDC or XLM price");
  const oraclePrice = Number(px.price) / Number(pu.price);
  return {
    at: new Date().toISOString(),
    ledger: latest.sequence,
    reserves: Object.fromEntries(pool.tokens.map((t, i) => [symbolOf(d, t) ?? t, pool.reserves[i]!.toString()])),
    poolPrice,
    oraclePrice,
    oracleTimestamp: Number(px.timestamp < pu.timestamp ? px.timestamp : pu.timestamp),
    poolDeviationBps: ((poolPrice - oraclePrice) / oraclePrice) * 10_000,
  };
}

/** Ledger, close time and return value of a transaction, or null when the RPC no longer has it. */
async function txInfo(chain: Chain, hash: string): Promise<FillInfo | null> {
  const t = await withRetry(() => chain.server.getTransaction(hash), 4, 2_000);
  if (t.status !== rpc.Api.GetTransactionStatus.SUCCESS) return null;
  const amountOut = t.returnValue ? String(scValToNative(t.returnValue)) : undefined;
  return { ledger: t.ledger, closeTime: Number(t.createdAt), amountOut };
}

function gitCommit(): string | undefined {
  try {
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf-8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "."], { encoding: "utf-8" }).trim() !== "";
    return dirty ? `${head}+dirty` : head;
  } catch {
    return undefined;
  }
}

async function run(args: string[]): Promise<void> {
  const label = flag(args, "label") ?? "baseline";
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(label)) throw new Error("--label: letters, digits, dot, dash, underscore");
  const kind = (flag(args, "kind") ?? "roundtrip") as RunReport["kind"];
  if (!["entry", "close", "roundtrip"].includes(kind)) throw new Error("--kind must be entry, close or roundtrip");
  const entryBps = intFlag(args, "size-bps", 5_000, 1, 10_000);

  const deployment = loadDeployment();
  const chain = new Chain(deployment);
  const state = loadState();
  if (!state) throw new Error(`no fleet in ${STATE_PATH}; run \`pnpm load-test setup\` first`);
  checkDeployment(state, deployment);
  const stateVaults = state.vaults.filter((v) => v.address).map((v) => ({ index: v.index, address: v.address! }));
  if (stateVaults.length === 0) throw new Error("the fleet has no vaults yet; run `pnpm load-test setup`");
  const unfunded = state.vaults.filter((v) => v.status !== "funded").length;
  if (unfunded > 0) console.log(`note: ${unfunded} vaults are not fully set up; they are in the report as they are`);

  const health = await agent<{ relayer: string; channels?: string[]; enclave: { signing_key?: string; error?: string } }>("/health");
  if (!health.enclave.signing_key) throw new Error(`enclave not reachable through the agent: ${health.enclave.error}`);
  const onChainKey = await chain.enclaveSigningKey();
  if (!onChainKey || Buffer.from(onChainKey).toString("hex") !== health.enclave.signing_key) {
    throw new Error("the running enclave's key is not the one registered on-chain; run scripts/register-enclave.sh");
  }
  const encryptionKey = await chain.enclaveEncryptionKey();
  if (!encryptionKey) throw new Error("no enclave encryption key registered");
  console.log(
    `agent ok, relayer ${health.relayer}${health.channels?.length ? ` with ${health.channels.length} channels` : ""}; ` +
      `enclave key matches the Enclave Registry; ${stateVaults.length} vaults`,
  );

  const leader = keypairOf(state.leader);
  // The relay serves a job's per-vault results (vault, order, attempts, channel) only to the job's leader.
  const session = leaderSession(AGENT, leader);
  await session.token();
  const startedAt = new Date();
  const report: RunReport = {
    label,
    startedAt: startedAt.toISOString(),
    kind,
    network: deployment.network,
    vaultFactory: deployment.contracts.vaultFactory,
    pool: deployment.venues[0]!.pool,
    leader: leader.publicKey(),
    relayer: health.relayer,
    channels: health.channels ?? [],
    enclaveSigningKey: health.enclave.signing_key,
    agentUrl: AGENT,
    gitCommit: gitCommit(),
    vaultCount: stateVaults.length,
    signals: [],
  };
  ensureDir(RUNS_DIR);
  const base = join(RUNS_DIR, `${startedAt.toISOString().replace(/[:]/g, "-").replace(/\.\d+Z$/, "Z")}-${label}`);
  const write = () => {
    report.finishedAt = new Date().toISOString();
    writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
    writeFileSync(`${base}.md`, renderMarkdown(report) + "\n", { mode: 0o600 });
  };
  const timeoutMs = Math.max(10 * 60_000, 15_000 * stateVaults.length);

  const sendSignal = async (sigKind: SignalKind, sizeBps: number, entryRef?: string): Promise<SignalReport> => {
    const sealed = prepareSignal({ kind: sigKind, leader: leader.publicKey(), base: "XLM", quote: "USDC", sizeBps, entryRef }, encryptionKey);
    const commitment = sealed.commitmentHex;
    const post = () => agent("/signals", { commitment, ciphertext: sealed.ciphertextHex });
    let before: MarketSnapshot | undefined;
    let after: MarketSnapshot | undefined;
    let commit: { tx: string; ledger: number; closeTime: number } | undefined;
    let job: Job | undefined;
    let timedOut = false;
    let reposted = false;
    let wallSecs: number | undefined;
    let error: string | undefined;
    const fills: Record<string, FillInfo> = {};
    const note = (step: string, e: unknown) => {
      const m = `${step}: ${messageOf(e)}`;
      error = error ? `${error}; ${m}` : m;
      console.error(`  ${sigKind}: ${m}`);
    };
    // Before the commit, any failure stops this signal: nothing is committed, so nothing trades.
    let t0 = Date.now();
    let committedHash: string | undefined;
    let committedLedger: number | undefined;
    try {
      await retrying(`${sigKind} post`, post, 4);
      before = await retrying(`${sigKind} market before`, () => snapshot(chain), 4);
      t0 = Date.now();
      try {
        const committed = await chain.commitSignal(leader.publicKey(), keypairSigner(leader), sealed);
        committedHash = committed.hash;
        committedLedger = committed.ledger;
      } catch (e) {
        // The answer may have been lost after the commit landed: if the record is there, the relay trades it.
        const landed = await retrying(`${sigKind} commit lookup`, () => chain.signalRecord(sealed.commitment), 4).catch(() => null);
        if (!landed) throw e;
        note("commit (landed, answer lost)", e);
        committedLedger = landed.ledger;
      }
    } catch (e) {
      note("before commit", e);
    }
    if (committedLedger !== undefined) {
      const info = committedHash ? await retrying(`${sigKind} commit tx`, () => txInfo(chain, committedHash!), 4).catch(() => null) : null;
      commit = { tx: committedHash ?? "", ledger: committedLedger ?? info?.ledger ?? 0, closeTime: info?.closeTime ?? Math.floor(t0 / 1000) };
      console.log(`\n${sigKind}: committed ${commitment.slice(0, 16)}… in ledger ${commit.ledger} (${EXPLORER}${committedHash ?? "?"})`);
      if (sigKind === "entry") {
        state.lastEntry = { commitment, at: new Date().toISOString(), label };
        saveState(state);
      }
      ({ job, timedOut } = await waitForJob(session, commitment, timeoutMs, sigKind));
      if (!timedOut && job && (job.status === "partial" || job.status === "failed")) {
        // At most one re-post: the relay then runs only the vaults that have not traded the signal.
        console.log(`  ${sigKind}: ${job.status} (${job.error ?? "some vaults failed"}); re-posting once`);
        reposted = true;
        try {
          await retrying(`${sigKind} re-post`, post, 4);
          ({ job, timedOut } = await waitForJob(session, commitment, timeoutMs, sigKind));
        } catch (e) {
          note("re-post", e);
        }
      }
      wallSecs = (Date.now() - t0) / 1000;
      try {
        after = await retrying(`${sigKind} market after`, () => snapshot(chain), 4);
      } catch (e) {
        note("market after", e);
      }
      const txs = (job?.results ?? []).filter((r) => r.status === "submitted" && r.tx).map((r) => r.tx!);
      for (let i = 0; i < txs.length; i += 4) {
        const batch = txs.slice(i, i + 4);
        const infos = await Promise.all(batch.map((h) => retrying(`fill ${h.slice(0, 8)}`, () => txInfo(chain, h), 4).catch(() => null)));
        batch.forEach((h, j) => {
          if (infos[j]) fills[h] = infos[j]!;
        });
      }
    }
    return buildSignalReport({
      deployment,
      kind: sigKind,
      commitment,
      sizeBps,
      entryRef,
      stateVaults,
      job,
      reposted,
      timedOut,
      fills,
      commit,
      before,
      after,
      wallSecs,
      error,
    });
  };

  if (kind === "close") {
    const entryRef = flag(args, "entry-ref") ?? state.lastEntry?.commitment;
    if (!entryRef) throw new Error("--kind close needs an entry: pass --entry-ref <commitment> or run an entry first");
    report.signals.push(await sendSignal("close", 10_000, entryRef));
  } else {
    const entry = await sendSignal("entry", entryBps);
    report.signals.push(entry);
    write();
    if (kind === "roundtrip") {
      // Close whatever filled, so the fleet is back in USDC for the next run.
      if (entry.submitted > 0) report.signals.push(await sendSignal("close", 10_000, entry.commitment));
      else console.log("\nno vault filled the entry; not sending a close");
    }
  }
  write();
  console.log(`\n${renderMarkdown(report)}`);
  console.log(`report: ${base}.json\n        ${base}.md`);
}

// -- main -----------------------------------------------------------------------------------

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "setup") return setup(args);
  if (cmd === "run") return run(args);
  throw new Error("usage: pnpm load-test setup [--vaults 50] [--usdc 20] | run [--label name] [--kind entry|close|roundtrip] [--size-bps 5000] [--entry-ref hex]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(messageOf(e));
    process.exit(1);
  });
}
