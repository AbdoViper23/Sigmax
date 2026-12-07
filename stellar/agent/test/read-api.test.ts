import { Keypair, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";


import { createApi, parseCorsOrigins, RateLimiter, type ApiRequest } from "../src/http.js";
import { Indexer } from "../src/indexer.js";
import { IdentityVerifier } from "../src/identity.js";
import { LeaderBook } from "../src/leaders.js";
import { OwnerLookup } from "../src/owners.js";
import {
  ReadApi,
  type LeaderDetail,
  type LeaderPositions,
  type LeaderSummary,
  type OwnedVault,
  type ReadApiOptions,
  type Trade,
  type VaultPositions,
  type VaultSummary,
} from "../src/read-api.js";
import { Sessions } from "../src/session.js";
import { SharePages } from "../src/share.js";
import type { RawEvent } from "../src/indexer.js";
import type { SignalJob } from "../src/relay.js";
import { contractId, DEPLOYMENT, LEADER, OTHER_LEADER, POOL, USDC, XLM } from "./fakes.js";
import {
  at,
  fakeRpc,
  newSnapshot,
  newStore,
  signalEvent,
  snapshotChain,
  swapEvent,
  transferEvent,
  vaultEvent,
  type ChainVault,
  type FakeSnapshotChain,
} from "./index-fakes.js";
import { signIn } from "./session-fakes.js";

/** Vault owners, with keys: they sign in for their vaults' owner-only routes. */
const ALICE_KP = Keypair.random();
const BOB_KP = Keypair.random();
const ALICE = ALICE_KP.publicKey();
const BOB = BOB_KP.publicKey();
/** A leader with signals and no followers. */
const LONER = "GAAA4X5NKXYJCXSBFPBGSBJZAXJC6YOTEGKE6XND2EEFLVINP3WZKYNN";
const [V1, V2, V3, LATE] = [contractId(11), contractId(12), contractId(13), contractId(14)];
const SIG_A = "aa".repeat(32);
const SIG_B = "bb".repeat(32);
const SIG_C = "cc".repeat(32);
const WEB = "http://localhost:5174";
/** The leader's close of the world's XLM buys. */
const SIG_X = "ee".repeat(32);

/** A close signal (seq 3) at `ledger`: V1 sells the 7400 XLM it holds (3500 + 3900), V2 its 3500. */
function closeAll(ledger: number, v1 = 7_400n, v2 = 3_500n): RawEvent[] {
  const sell = { leader: LEADER, signal: SIG_X, tokenIn: XLM, tokenOut: USDC, minOut: 1n };
  return [
    signalEvent({ ledger, leader: LEADER, commitment: SIG_X, seq: 3 }),
    swapEvent({ ...sell, ledger: ledger + 1, vault: V1, amountIn: v1, tx: "x1" }),
    swapEvent({ ...sell, ledger: ledger + 1, n: 1, vault: V2, amountIn: v2, tx: "x2" }),
  ];
}

const USD = 10_000_000n;
/** A token the oracle has no price for. */
const ODD = contractId(60);

function world(
  opts: {
    vaults?: Record<string, ChainVault>;
    counts?: Record<string, number>;
    jobs?: SignalJob[];
    extra?: RawEvent[];
    createdBefore?: string[];
    identity?: ReadApiOptions["identity"];
    isListed?: ReadApiOptions["isListed"];
  } = {},
) {
  const vaults = opts.vaults ?? {
    // 100 USDC and 40 XLM ($10): $110.
    [V1]: { owner: ALICE, leader: LEADER, usdc: 100n * USD, xlm: 40n * USD },
    // 50 USDC: $50.
    [V2]: { owner: BOB, leader: LEADER, usdc: 50n * USD },
    [V3]: { owner: ALICE, leader: OTHER_LEADER, usdc: 7n * USD },
  };
  const events = [
    // `createdBefore`: vaults created before the indexed history, so their creation is not indexed.
    ...[
      vaultEvent({ ledger: 200, owner: ALICE, leader: LEADER, vault: V1, index: 0 }),
      vaultEvent({ ledger: 201, owner: BOB, leader: LEADER, vault: V2, index: 1 }),
      vaultEvent({ ledger: 202, owner: ALICE, leader: OTHER_LEADER, vault: V3, index: 2 }),
    ].filter((_, i) => !opts.createdBefore?.includes([V1, V2, V3][i]!)),
    signalEvent({ ledger: 300, leader: LEADER, commitment: SIG_A, seq: 1 }),
    swapEvent({ ledger: 302, vault: V1, signal: SIG_A, leader: LEADER, tx: "t1" }),
    swapEvent({ ledger: 302, n: 1, vault: V2, signal: SIG_A, leader: LEADER, tx: "t2" }),
    signalEvent({ ledger: 400, leader: LEADER, commitment: SIG_B, seq: 2 }),
    swapEvent({ ledger: 401, vault: V1, signal: SIG_B, leader: LEADER, tx: "t3" }),
    signalEvent({ ledger: 500, leader: LONER, commitment: SIG_C, seq: 1 }),
    ...(opts.extra ?? []),
  ];
  const rpc = fakeRpc({ events });
  rpc.state.txs.set("t1", { status: "success", returnValue: undefined });
  const chain = snapshotChain(vaults, opts.counts ?? { [LEADER]: 2, [LONER]: 1 });
  const store = newStore();
  const snapshot = newSnapshot(chain);
  const jobs = new Map((opts.jobs ?? []).map((j) => [j.commitment, j]));
  const relay = { get: vi.fn((c: string) => jobs.get(c)), list: () => [...jobs.values()] };
  const indexer = new Indexer(DEPLOYMENT, rpc, store, snapshot, relay, { log: () => {} });
  const read = new ReadApi({ store, snapshot, indexer, relay, identity: opts.identity, isListed: opts.isListed });
  const sync = async () => {
    while (await indexer.tick());
    await snapshot.refresh(store.signals.map((s) => s.leader));
  };
  const sessions = new Sessions({ webOrigin: WEB, relayOrigin: "http://relay", network: "testnet" });
  return { rpc, chain, store, snapshot, indexer, read, sync, sessions, vaults: vaults as Record<string, ChainVault>, jobs };
}

/** `Authorization` for `kp`'s session. */
const bearer = async (sessions: Sessions, kp: Keypair) => ({ authorization: `Bearer ${await signIn(sessions, kp)}` });

function api(read: ReadApi, perMinute = 300, sessions?: Sessions) {
  const handler = createApi({
    relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
    health: async () => ({ ok: true }),
    corsOrigins: parseCorsOrigins(undefined),
    rateLimit: new RateLimiter(2),
    read,
    readRateLimit: new RateLimiter(perMinute),
    sessions,
  });
  return (url: string, req: Partial<ApiRequest> = {}) =>
    handler({ method: "GET", url, ip: "203.0.113.7", body: async () => "", ...req });
}

describe("read API", () => {
  it("answers 503 until the indexer has caught up and the snapshot has been read", async () => {
    const w = world();
    const get = api(w.read);
    const before = await get("/leaders");
    expect(before.status).toBe(503);
    expect(before.body).toMatchObject({ ready: false, caughtUp: false });
    expect((await get("/index/status")).status).toBe(200);

    while (await w.indexer.tick());
    expect((await get("/leaders")).status).toBe(503);
    await w.snapshot.refresh();
    expect((await get("/leaders")).status).toBe(200);
  });

  it("lists every leader with counts, delegated funds and copied trades", async () => {
    const w = world();
    await w.sync();
    const res = await api(w.read)("/leaders");
    expect(res.status).toBe(200);
    expect(res.body as LeaderSummary[]).toEqual([
      { address: LEADER, signals: 2, lastSignalAt: new Date(1_796_000_000_000 + 400 * 5_000).toISOString(), followers: 2, delegatedUsd: String(160n * USD), copiedTrades: 3 },
      { address: OTHER_LEADER, signals: 0, lastSignalAt: null, followers: 1, delegatedUsd: String(7n * USD), copiedTrades: 0 },
      { address: LONER, signals: 1, lastSignalAt: new Date(1_796_000_000_000 + 500 * 5_000).toISOString(), followers: 0, delegatedUsd: "0", copiedTrades: 0 },
    ]);
  });

  it("takes the signal count from the registry when it knows more than the indexed history", async () => {
    const w = world({ counts: { [LEADER]: 9 } });
    await w.sync();
    const leaders = w.read.leaders();
    expect(leaders.find((l) => l.address === LEADER)!.signals).toBe(9);
    // No registry count for this one: the indexed events.
    expect(leaders.find((l) => l.address === LONER)!.signals).toBe(1);
  });

  it("shows a leader's recent signals and trades, newest first, with per-vault outcomes", async () => {
    const job: SignalJob = {
      commitment: SIG_B,
      receivedAt: 1,
      status: "partial",
      results: [
        { vault: V1, status: "submitted", attempts: 1, tx: "t3", amountOut: "3900" },
        { vault: V2, status: "skipped", attempts: 0, reason: "balance too small" },
        { vault: V3, status: "failed", attempts: 3 },
      ],
    };
    // Both vaults sell all they bought: the leader's XLM position is finished, so its trades are listed.
    const w = world({ jobs: [job], extra: [...closeAll(900)] });
    await w.sync();
    const res = await api(w.read)(`/leaders/${LEADER}`);
    expect(res.status).toBe(200);
    const body = res.body as LeaderDetail;
    expect(body).toMatchObject({ address: LEADER, signals: 3, followers: 2, copiedTrades: 5 });
    expect(body.recentSignals.map((s) => [s.commitment, s.seq, s.vaults])).toEqual([
      [SIG_X, 3, { submitted: 2, skipped: null, failed: null, source: "chain" }],
      [SIG_B, 2, { submitted: 1, skipped: 1, failed: 1, source: "relay" }],
      [SIG_A, 1, { submitted: 2, skipped: null, failed: null, source: "chain" }],
    ]);
    expect(body.recentTrades.map((t) => [t.vault, t.signal, t.tx, t.amountIn, t.amountOut, t.minOut])).toEqual([
      [V2, SIG_X, "x2", "3500", null, "1"],
      [V1, SIG_X, "x1", "7400", null, "1"],
      // The chain lookup gave no output; the relay's own result has it.
      [V1, SIG_B, "t3", "500", "3900", "3500"],
      [V2, SIG_A, "t2", "500", null, "3500"],
      [V1, SIG_A, "t1", "500", null, "3500"],
    ]);
    expect(body.recentTrades[2]).toMatchObject({ tokenIn: USDC, tokenOut: XLM, ledger: 401, leader: LEADER });
  });

  it("keeps the run counts after the relay forgot the job", async () => {
    const job: SignalJob = { commitment: SIG_A, receivedAt: 1, status: "done", results: [{ vault: V1, status: "submitted", attempts: 1 }, { vault: V2, status: "submitted", attempts: 1 }, { vault: V3, status: "skipped", attempts: 0 }] };
    const w = world({ jobs: [job] });
    await w.sync();
    w.jobs.clear();
    const detail = w.read.leader(LEADER);
    expect(detail.recentSignals.find((s) => s.commitment === SIG_A)!.vaults).toEqual({ submitted: 2, skipped: 1, failed: 0, source: "relay" });
  });

  it("serves a leader with signals but no followers, and an unknown leader as zeros", async () => {
    const w = world();
    await w.sync();
    const get = api(w.read);
    const loner = (await get(`/leaders/${LONER}`)).body as LeaderDetail;
    expect(loner).toMatchObject({ signals: 1, followers: 0, delegatedUsd: "0", copiedTrades: 0, recentTrades: [] });
    expect(loner.recentSignals).toHaveLength(1);
    expect(loner.recentSignals[0]!.vaults).toEqual({ submitted: 0, skipped: null, failed: null, source: "chain" });

    const nobody = await get(`/leaders/${ALICE}`);
    expect(nobody.status).toBe(200);
    expect(nobody.body).toEqual({
      address: ALICE,
      signals: 0,
      lastSignalAt: null,
      followers: 0,
      delegatedUsd: "0",
      copiedTrades: 0,
      homeDomain: null,
      verified: false,
      signalsTotal: 0,
      finishedTrades: 0,
      endedByFollowers: 0,
      recentSignals: [],
      recentTrades: [],
    });
    expect((await get("/leaders/not-an-address")).status).toBe(400);
  });

  it("lists only the leaders Sigmax lists, and says on each leader's page whether it is listed", async () => {
    const w = world({ isListed: (a) => a === LEADER || a === LONER });
    await w.sync();
    const get = api(w.read);
    expect(((await get("/leaders")).body as LeaderSummary[]).map((l) => l.address)).toEqual([LEADER, LONER]);

    const listed = await get(`/leaders/${LEADER}`);
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ address: LEADER, listed: true, followers: 2 });
    // An unlisted leader's page, its finished trades and its vaults are still served.
    const unlisted = await get(`/leaders/${OTHER_LEADER}`);
    expect(unlisted.status).toBe(200);
    expect(unlisted.body).toMatchObject({ address: OTHER_LEADER, listed: false, followers: 1 });
    expect((await get(`/leaders/${OTHER_LEADER}/positions`)).status).toBe(200);
    expect((await get(`/vaults/${V3}/summary`)).status).toBe(200);
  });

  it("lists a leader once the admin approves it, and drops it when the admin removes it", async () => {
    const adminKp = Keypair.random();
    const book = new LeaderBook(undefined, { admin: adminKp.publicKey(), seed: [LEADER], log: () => {} });
    const w = world({ isListed: (a) => book.isApproved(a) });
    await w.sync();
    const handler = createApi({
      relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
      health: async () => ({ ok: true }),
      corsOrigins: parseCorsOrigins(undefined),
      rateLimit: new RateLimiter(2),
      read: w.read,
      sessions: w.sessions,
      leaderBook: book,
    });
    const listed = async () =>
      ((await handler({ method: "GET", url: "/leaders", ip: "203.0.113.7", body: async () => "" })).body as LeaderSummary[]).map((l) => l.address);
    const decide = async (address: string, action: string) =>
      handler({ method: "POST", url: `/admin/leaders/${address}`, ip: "203.0.113.7", contentType: "application/json", ...(await bearer(w.sessions, adminKp)), body: async () => JSON.stringify({ action }) });

    expect(await listed()).toEqual([LEADER]);
    expect((await decide(LONER, "approve")).status).toBe(200);
    expect(await listed()).toEqual([LEADER, LONER]);
    expect((await w.read.route(`/leaders/${LONER}`, new URLSearchParams())!()).body).toMatchObject({ listed: true });
    expect((await decide(LEADER, "remove")).status).toBe(200);
    expect(await listed()).toEqual([LONER]);
    expect((await w.read.route(`/leaders/${LEADER}`, new URLSearchParams())!()).body).toMatchObject({ listed: false, followers: 2 });
  });

  it("serves every leader, without a listed field, when no list is configured", async () => {
    const w = world();
    await w.sync();
    expect(((await api(w.read)("/leaders")).body as LeaderSummary[])).toHaveLength(3);
    expect((await api(w.read)(`/leaders/${LEADER}`)).body).not.toHaveProperty("listed");
  });

  it("adds the leader's domain identity from the cache, checking it in the background on first request", async () => {
    const readAccount = vi.fn(async () => ({ found: true as const, homeDomain: "leader.example" }));
    const identity = new IdentityVerifier({
      readAccount,
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async () => ({
        status: 200,
        body: (async function* () {
          yield Buffer.from(`ACCOUNTS = ["${LEADER}"]`);
        })(),
        close: () => {},
      }),
    });
    const w = world({ identity });
    await w.sync();
    const get = api(w.read);
    expect((await get(`/leaders/${LEADER}`)).body).toMatchObject({ address: LEADER, signals: 2, homeDomain: null, verified: false });
    await vi.waitFor(async () => expect((await get(`/leaders/${LEADER}`)).body).toMatchObject({ homeDomain: "leader.example", verified: true }));
    expect(readAccount).toHaveBeenCalledTimes(1);
    // The list is unchanged: identity is on the detail route only.
    expect((await get("/leaders")).body as LeaderSummary[]).not.toContainEqual(expect.objectContaining({ homeDomain: expect.anything() }));
  });

  it("moves a vault that changes leader at the next snapshot, and keeps its past trades with the old leader", async () => {
    const w = world();
    await w.sync();
    w.vaults[V2]!.leader = OTHER_LEADER;
    await w.snapshot.refresh();
    const leaders = w.read.leaders();
    expect(leaders.find((l) => l.address === LEADER)).toMatchObject({ followers: 1, delegatedUsd: String(110n * USD), copiedTrades: 3 });
    expect(leaders.find((l) => l.address === OTHER_LEADER)).toMatchObject({ followers: 2, delegatedUsd: String(57n * USD), copiedTrades: 0 });
    expect((await api(w.read)("/vaults?owner=" + BOB)).body).toEqual([{ vault: V2, leader: OTHER_LEADER, createdAt: expect.any(String), netDepositedUsd: "0", historyComplete: true }]);
  });

  it("lists an owner's vaults, including one created since the last snapshot, and follows a handover", async () => {
    const w = world();
    await w.sync();
    const get = api(w.read);
    expect((await get(`/vaults?owner=${ALICE}`)).body as OwnedVault[]).toEqual([
      { vault: V1, leader: LEADER, createdAt: new Date(1_796_000_000_000 + 200 * 5_000).toISOString(), netDepositedUsd: "0", historyComplete: true },
      { vault: V3, leader: OTHER_LEADER, createdAt: new Date(1_796_000_000_000 + 202 * 5_000).toISOString(), netDepositedUsd: "0", historyComplete: true },
    ]);

    // A new vault: its creation event is indexed before the next snapshot reads it.
    w.vaults[LATE] = { owner: BOB, leader: LONER, usdc: 5n * USD };
    w.rpc.state.latest = 1_100;
    w.rpc.state.events.push(vaultEvent({ ledger: 1_050, owner: BOB, leader: LONER, vault: LATE, index: 3 }));
    while (await w.indexer.tick());
    expect((await get(`/vaults?owner=${BOB}`)).body).toEqual([
      { vault: V2, leader: LEADER, createdAt: expect.any(String), netDepositedUsd: "0", historyComplete: true },
      { vault: LATE, leader: LONER, createdAt: expect.any(String), netDepositedUsd: "0", historyComplete: true },
    ]);
    expect(w.read.leaders().find((l) => l.address === LONER)).toMatchObject({ followers: 1, delegatedUsd: "0" });

    // Bob hands V2 over to Alice; the snapshot reads the new owner.
    w.vaults[V2]!.owner = ALICE;
    await w.snapshot.refresh();
    expect(((await get(`/vaults?owner=${ALICE}`)).body as OwnedVault[]).map((v) => v.vault)).toEqual([V1, V2, V3]);
    expect(((await get(`/vaults?owner=${BOB}`)).body as OwnedVault[]).map((v) => v.vault)).toEqual([LATE]);
    expect(w.read.leaders().find((l) => l.address === LONER)).toMatchObject({ followers: 1, delegatedUsd: String(5n * USD) });

    expect((await get("/vaults?owner=nope")).status).toBe(400);
    expect((await get("/vaults")).status).toBe(400);
  });

  it("lists a vault without a leader when its policy does not decode", async () => {
    const w = world();
    w.vaults[V3]!.broken = true;
    await w.sync();
    expect(w.read.vaultsOf(ALICE)).toEqual([
      { vault: V1, leader: LEADER, createdAt: expect.any(String), netDepositedUsd: "0", historyComplete: true },
      { vault: V3, leader: null, createdAt: expect.any(String), netDepositedUsd: "0", historyComplete: true },
    ]);
    expect(w.read.leaders().find((l) => l.address === OTHER_LEADER)).toBeUndefined();
  });

  it("shows one vault's copied trades, those of open trades to its owner only, and refuses addresses that are not factory vaults", async () => {
    const w = world();
    await w.sync();
    const get = api(w.read, 300, w.sessions);
    // Both buys are of a trade still open: only the vault's owner sees them.
    const guest = await get(`/vaults/${V1}/activity`);
    expect(guest).toMatchObject({ status: 200, body: [] });
    const res = await get(`/vaults/${V1}/activity`, await bearer(w.sessions, ALICE_KP));
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((res.body as Trade[]).map((t) => [t.signal, t.tx])).toEqual([
      [SIG_B, "t3"],
      [SIG_A, "t1"],
    ]);
    expect((await get(`/vaults/${V1}/activity`, await bearer(w.sessions, BOB_KP))).body).toEqual([]);
    expect((await get(`/vaults/${V3}/activity`)).body).toEqual([]);
    expect((await get(`/vaults/${contractId(77)}/activity`)).status).toBe(404);
    expect((await get(`/vaults/${ALICE}/activity`)).status).toBe(400);
  });

  it("summarizes a vault's deposits and withdrawals, with net deposited per token and in USD at the latest prices", async () => {
    const w = world({
      extra: [
        transferEvent({ ledger: 210, vault: V1, kind: "deposit", account: ALICE, amount: 100n * USD, tx: "d1" }),
        transferEvent({ ledger: 211, vault: V1, kind: "deposit", token: XLM, account: ALICE, amount: 40n * USD, tx: "d2" }),
        transferEvent({ ledger: 450, vault: V1, kind: "withdraw", account: BOB, amount: 30n * USD, tx: "w1" }),
        // V2 was funded by plain transfer, then withdrawn from: the net is negative.
        transferEvent({ ledger: 460, vault: V2, kind: "withdraw", account: BOB, amount: 5n * USD, tx: "w2" }),
        // V3 got a token the oracle does not price.
        transferEvent({ ledger: 470, vault: V3, kind: "deposit", account: ALICE, amount: 7n * USD, tx: "d3" }),
        transferEvent({ ledger: 471, vault: V3, kind: "deposit", token: ODD, account: ALICE, amount: 3n, tx: "d4" }),
      ],
    });
    await w.sync();
    const get = api(w.read);

    const res = await get(`/vaults/${V1}/summary`);
    expect(res.status).toBe(200);
    expect(res.body as VaultSummary).toEqual({
      vault: V1,
      deposits: [
        { token: XLM, amount: String(40n * USD), from: ALICE, tx: "d2", ledger: 211, at: at(211) },
        { token: USDC, amount: String(100n * USD), from: ALICE, tx: "d1", ledger: 210, at: at(210) },
      ],
      withdrawals: [{ token: USDC, amount: String(30n * USD), to: BOB, tx: "w1", ledger: 450, at: at(450) }],
      netDeposited: { [USDC]: String(70n * USD), [XLM]: String(40n * USD) },
      // 70 USDC at $1 and 40 XLM at $0.25.
      netDepositedUsd: String(80n * USD),
      historyComplete: true,
      since: at(112),
    });
    expect((await get(`/vaults/${V2}/summary`)).body).toMatchObject({ netDeposited: { [USDC]: String(-5n * USD) }, netDepositedUsd: String(-5n * USD) });
    expect((await get(`/vaults/${V3}/summary`)).body).toMatchObject({ netDeposited: { [USDC]: String(7n * USD), [ODD]: "3" }, netDepositedUsd: null });

    expect(((await get(`/vaults?owner=${ALICE}`)).body as OwnedVault[]).map((v) => [v.vault, v.netDepositedUsd, v.historyComplete])).toEqual([
      [V1, String(80n * USD), true],
      [V3, null, true],
    ]);
    expect(((await get(`/vaults?owner=${BOB}`)).body as OwnedVault[]).map((v) => v.netDepositedUsd)).toEqual([String(-5n * USD)]);

    // Prices move: the USD figure follows the latest refresh.
    w.chain.oracleState.mockResolvedValueOnce({ decimals: 14, prices: { USDC: { price: 10n ** 14n, timestamp: 1n }, XLM: { price: 5n * 10n ** 13n, timestamp: 1n } } });
    await w.snapshot.refresh();
    expect(w.read.summary(V1).netDepositedUsd).toBe(String(90n * USD));

    expect((await get(`/vaults/${contractId(77)}/summary`)).status).toBe(404);
    expect((await get(`/vaults/${ALICE}/summary`)).status).toBe(400);
  });

  it("counts deposit and withdraw calls only: a vault funded by plain transfers has a zero net", async () => {
    const w = world();
    await w.sync();
    // V3 holds 7 USDC that came in by plain transfer: its balance counts, its net deposited does not.
    expect(w.read.leaders().find((l) => l.address === OTHER_LEADER)).toMatchObject({ delegatedUsd: String(7n * USD) });
    expect((await api(w.read)(`/vaults/${V3}/summary`)).body).toEqual({
      vault: V3,
      deposits: [],
      withdrawals: [],
      netDeposited: {},
      netDepositedUsd: "0",
      historyComplete: true,
      since: at(112),
    });
  });

  it("says when a vault's history is incomplete: created before the indexed history, or before skipped ledgers", async () => {
    const w = world({ createdBefore: [V1], extra: [transferEvent({ ledger: 220, vault: V1, kind: "deposit", account: ALICE, amount: 2n * USD })] });
    await w.sync();
    const get = api(w.read);
    // V1 is a factory vault the snapshot knows, but its creation predates the indexed ledgers.
    expect((await get(`/vaults/${V1}/summary`)).body).toMatchObject({ netDeposited: { [USDC]: String(2n * USD) }, historyComplete: false, since: at(112) });
    expect(((await get(`/vaults?owner=${ALICE}`)).body as OwnedVault[]).map((v) => [v.vault, v.createdAt, v.historyComplete])).toEqual([
      [V1, null, false],
      [V3, at(202), true],
    ]);

    // The relay was down longer than the RPC keeps events: vaults created before the gap are incomplete.
    w.vaults[LATE] = { owner: BOB, leader: LONER };
    w.rpc.state.oldest = 2_000;
    w.rpc.state.latest = 2_100;
    w.rpc.state.events.push(vaultEvent({ ledger: 2_050, owner: BOB, leader: LONER, vault: LATE, index: 3 }));
    while (await w.indexer.tick());
    expect(w.read.summary(V2).historyComplete).toBe(false);
    expect(w.read.summary(LATE).historyComplete).toBe(true);
  });

  it("serves empty lists when nothing happened on-chain yet", async () => {
    const rpc = fakeRpc();
    const chain: FakeSnapshotChain = snapshotChain({});
    const store = newStore();
    const snapshot = newSnapshot(chain);
    const indexer = new Indexer(DEPLOYMENT, rpc, store, snapshot, undefined, { log: () => {} });
    const read = new ReadApi({ store, snapshot, indexer });
    while (await indexer.tick());
    await snapshot.refresh();
    const get = api(read);
    expect((await get("/leaders")).body).toEqual([]);
    expect((await get(`/vaults?owner=${ALICE}`)).body).toEqual([]);
    expect((await get("/index/status")).body).toMatchObject({ ready: true, signals: 0, swaps: 0, factoryVaults: 0, gaps: [] });
  });

  it("uses the API's CORS handling and its own rate limit, apart from POST /signals", async () => {
    const w = world();
    await w.sync();
    const get = api(w.read, 2);

    const ok = await get("/leaders", { origin: WEB });
    expect(ok.headers).toMatchObject({ "access-control-allow-origin": WEB, vary: "Origin", "content-type": "application/json" });
    const foreign = await get("/leaders", { origin: "https://evil.example" });
    expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();

    const limited = await get(`/leaders/${LEADER}`);
    expect(limited.status).toBe(429);
    // Another address has its own bucket.
    expect((await get("/leaders", { ip: "198.51.100.1" })).status).toBe(200);
    // Writes are not read routes, and the existing routes are not limited by the read bucket.
    expect((await get("/leaders", { method: "POST" })).status).toBe(404);
    expect((await get("/health")).status).toBe(200);
    expect((await get("/signals")).status).toBe(200);
  });

  it("is absent when the API has no read routes", async () => {
    const handler = createApi({
      relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
      health: async () => ({ ok: true }),
      corsOrigins: [],
      rateLimit: new RateLimiter(2),
    });
    const res = await handler({ method: "GET", url: "/leaders", ip: "x", body: async () => "" });
    expect(res.status).toBe(404);
  });
});

describe("read API: outcomes, reasons and completeness", () => {
  const T1 = Date.parse("2026-12-01T10:00:00Z");
  const T2 = Date.parse("2026-12-02T10:00:00Z");
  const jobs = (): SignalJob[] => [
    {
      commitment: SIG_A,
      receivedAt: 1,
      status: "done",
      finishedAt: T1 + 5_000,
      results: [
        { vault: V1, status: "submitted", attempts: 1, tx: "t1", at: T1 },
        { vault: V2, status: "submitted", attempts: 1, tx: "t2", at: T1 + 1_000 },
      ],
    },
    {
      commitment: SIG_B,
      receivedAt: 2,
      status: "partial",
      finishedAt: T2 + 5_000,
      results: [
        { vault: V1, status: "submitted", attempts: 1, tx: "t3", at: T2 },
        { vault: V2, status: "skipped", attempts: 1, reason: "asset XLM is not in the vault policy", at: T2 + 1_000 },
        { vault: V3, status: "failed", attempts: 3, reason: "simulation failed: trapped at 0.1234", at: T2 + 2_000 },
      ],
    },
  ];

  it("counts a relay-run signal's vaults that were not copied by reason code, and leaves reasons out where it kept none", async () => {
    const w = world({ jobs: jobs().slice(1) });
    await w.sync();
    const body = (await api(w.read)(`/leaders/${LEADER}`)).body as LeaderDetail;
    const [b, a] = body.recentSignals;
    expect(b).toMatchObject({ commitment: SIG_B, vaults: { submitted: 1, skipped: 1, failed: 1, source: "relay" }, reasons: { unsupported: 1, other: 1 } });
    // Seen on-chain only: no outcomes, no reasons.
    expect(a!.vaults.source).toBe("chain");
    expect(a).not.toHaveProperty("reasons");
  });

  it("serves reasons {} for a run where every vault copied", async () => {
    const w = world({ jobs: jobs().slice(0, 1) });
    await w.sync();
    expect(w.read.leader(LEADER).recentSignals.find((s) => s.commitment === SIG_A)!.reasons).toEqual({});
  });

  it("serves a vault's outcomes newest first, from the kept data once the relay forgot the job", async () => {
    const w = world({ jobs: jobs() });
    await w.sync();
    w.jobs.clear();
    const get = api(w.read, 300, w.sessions);
    const bob = await bearer(w.sessions, BOB_KP);
    const alice = await bearer(w.sessions, ALICE_KP);
    // The vault's owner only: 401 for a guest and for anyone else.
    expect((await get(`/vaults/${V2}/outcomes`)).status).toBe(401);
    expect((await get(`/vaults/${V2}/outcomes`, alice)).status).toBe(401);
    expect((await get(`/vaults/${V2}/outcomes`, bob)).body).toEqual([
      { signal: SIG_B, signalSeq: 2, status: "skipped", reason: "unsupported", at: new Date(T2 + 1_000).toISOString() },
      { signal: SIG_A, signalSeq: 1, status: "copied", reason: null, at: new Date(T1 + 1_000).toISOString() },
    ]);
    expect((await get(`/vaults/${V3}/outcomes`, alice)).body).toEqual([
      { signal: SIG_B, signalSeq: 2, status: "failed", reason: "other", at: new Date(T2 + 2_000).toISOString() },
    ]);
    // The signal summary reads the same kept outcomes.
    expect(w.read.leader(LEADER).recentSignals[0]!.reasons).toEqual({ unsupported: 1, other: 1 });
    // Never the relay's or the enclave's text.
    const all = JSON.stringify([(await get(`/leaders/${LEADER}`)).body, (await get(`/vaults/${V2}/outcomes`, bob)).body, (await get(`/vaults/${V3}/outcomes`, alice)).body]);
    expect(all).not.toMatch(/vault policy|XLM is|trapped|0\.1234/);
  });

  it("caps a vault's outcomes, and answers [] for a vault with none, 404 for a non-vault and 400 for a bad address", async () => {
    const w = world({ jobs: jobs() });
    await w.sync();
    const capped = new ReadApi({ store: w.store, snapshot: w.snapshot, indexer: w.indexer, vaultOutcomes: 1 });
    expect(capped.outcomes(V1).map((o) => o.signal)).toEqual([SIG_B]);
    const get = api(w.read, 300, w.sessions);
    const alice = await bearer(w.sessions, ALICE_KP);
    expect((await get(`/vaults/${LATE}/outcomes`)).status).toBe(401);
    expect((await get(`/vaults/${LATE}/outcomes`, alice)).status).toBe(404);
    expect((await get("/vaults/nope/outcomes")).status).toBe(400);
    const fresh = world();
    await fresh.sync();
    expect((await api(fresh.read, 300, fresh.sessions)(`/vaults/${V1}/outcomes`, await bearer(fresh.sessions, ALICE_KP))).body).toEqual([]);
  });

  it("gives every trade its signal's seq, null for a signal outside the indexed history", async () => {
    const outside = "dd".repeat(32);
    // Fills unknown: each buy counts its 3500 floor, so both vaults hold 7000 when they close.
    const w = world({ extra: [swapEvent({ ledger: 600, vault: V2, signal: outside, leader: LEADER, tx: "t9" }), ...closeAll(900, 7_000n, 7_000n)] });
    await w.sync();
    const body = w.read.leader(LEADER);
    expect(body.recentTrades.map((t) => [t.tx, t.signalSeq])).toEqual([
      ["x2", 3],
      ["x1", 3],
      ["t9", null],
      ["t3", 2],
      ["t2", 1],
      ["t1", 1],
    ]);
    expect(w.read.activity(V1).map((t) => [t.tx, t.signalSeq])).toEqual([
      ["x1", 3],
      ["t3", 2],
      ["t1", 1],
    ]);
  });

  it("counts follower vaults holding each token, from the snapshot, for the leader's own session only", async () => {
    const w = world();
    await w.sync();
    // V1 holds USDC and XLM, V2 USDC only; V3 follows another leader.
    expect(w.read.leader(LEADER, true).holdings).toEqual({ [USDC]: { vaults: 2 }, [XLM]: { vaults: 1 } });
    expect(w.read.leader(OTHER_LEADER, true).holdings).toEqual({ [USDC]: { vaults: 1 }, [XLM]: { vaults: 0 } });
    expect(w.read.leader(LONER, true).holdings).toEqual({});
    // What the leader holds is an open position: never in the public answer.
    expect(w.read.leader(LEADER)).not.toHaveProperty("holdings");
    w.vaults[V1]!.xlm = 0n;
    await w.snapshot.refresh();
    expect(w.read.leader(LEADER, true).holdings![XLM]).toEqual({ vaults: 0 });
  });

  it("lists the newest 200 signals by default and gives the total beside them", async () => {
    const extra = Array.from({ length: 204 }, (_, i) => signalEvent({ ledger: 700 + i, leader: LONER, commitment: (i + 1).toString(16).padStart(64, "0"), seq: i + 2 }));
    const w = world({ extra });
    await w.sync();
    const loner = w.read.leader(LONER);
    expect(loner.signalsTotal).toBe(205);
    expect(loner.signalsTotal).toBe(loner.signals);
    expect(loner.recentSignals).toHaveLength(200);
    expect(loner.recentSignals[0]!.seq).toBe(205);
    expect(w.read.leader(LEADER)).toMatchObject({ signals: 2, signalsTotal: 2 });
  });
});

describe("read API: masking while a signal has no copy", () => {
  const T = Date.parse("2026-12-03T10:00:00Z");
  // SIG_C (LONER's) has no swap on-chain; V1 and V2 skip it for reasons that hint at its pair or side.
  const zeroCopy = (): SignalJob => ({
    commitment: SIG_C,
    receivedAt: 1,
    status: "done",
    finishedAt: T + 5_000,
    results: [
      { vault: V1, status: "skipped", attempts: 1, reason: "vault holds none of the asset to sell", at: T },
      { vault: V2, status: "skipped", attempts: 1, reason: "asset XLM is not in the vault policy", at: T },
      { vault: V3, status: "skipped", attempts: 1, reason: "vault is paused", at: T },
    ],
  });

  it("serves no_balance and unsupported as other in reasons and in a vault's outcomes, from the job and from the kept data", async () => {
    const w = world({ jobs: [zeroCopy()] });
    await w.sync();
    const get = api(w.read, 300, w.sessions);
    const alice = await bearer(w.sessions, ALICE_KP);
    const bob = await bearer(w.sessions, BOB_KP);
    const reasons = () => w.read.leader(LONER).recentSignals.find((s) => s.commitment === SIG_C)!.reasons;
    expect(reasons()).toEqual({ other: 2, paused: 1 });
    expect((await get(`/vaults/${V1}/outcomes`, alice)).body).toEqual([{ signal: SIG_C, signalSeq: 1, status: "skipped", reason: "other", at: new Date(T).toISOString() }]);
    expect(((await get(`/vaults/${V2}/outcomes`, bob)).body as { reason: string }[])[0]!.reason).toBe("other");
    expect(((await get(`/vaults/${V3}/outcomes`, alice)).body as { reason: string }[])[0]!.reason).toBe("paused");
    w.jobs.clear();
    expect(reasons()).toEqual({ other: 2, paused: 1 });
    // The true codes are what is kept.
    expect(w.store.outcomesOf(SIG_C)).toMatchObject({ [V1]: { reason: "no_balance" }, [V2]: { reason: "unsupported" } });
  });

  it("serves the true codes once a copy of the signal is on-chain", async () => {
    const w = world({ jobs: [zeroCopy()] });
    await w.sync();
    w.jobs.clear();
    // Another relay's vault copies it later: the swap is public, so is its pair and side.
    w.rpc.state.latest = 1_100;
    w.rpc.state.events.push(swapEvent({ ledger: 1_050, vault: V3, signal: SIG_C, leader: LONER, tx: "t7" }));
    while (await w.indexer.tick());
    expect(w.read.leader(LONER).recentSignals[0]!.reasons).toEqual({ no_balance: 1, unsupported: 1, paused: 1 });
    expect(w.read.outcomes(V1)[0]!.reason).toBe("no_balance");
    expect(w.read.outcomes(V2)[0]!.reason).toBe("unsupported");
  });
});

describe("positions: access and no leak of a leader's open positions", () => {
  const UNIT = 10_000_000n;
  const [SIG1, SIG2, SIG3, SIG4] = ["01", "02", "03", "04"].map((b) => b.repeat(32)) as [string, string, string, string];
  /** Transactions of the open position: none may show at the leader level to anyone but the leader. */
  const OPEN_TXS = ["open-buy-v1", "open-buy-v2", "open-partial-v1"];
  const V2_WITHDRAW = "v2-withdraws-its-xlm";
  const V2_SALE = "v2-owner-sells-from-the-wallet";

  /**
   * `v2Left`: V2's owner takes its 400 XLM of the open trade out (ledger 650), unsold
   * (`withdrawal`) or sold from the wallet (`owner_exit`), while V1 is still in it: V2's own
   * position is then closed, inside a leader position that is still open.
   */
  /**
   * `v1Left`: then V1's owner withdraws its 300 XLM too (ledger 660): every vault of the open
   * position has left on its own, which closes it as ended by its followers.
   */
  async function leaderWorld(o: { v2Left?: "withdrawal" | "owner_exit"; v1Left?: boolean } = {}) {
    const kp = Keypair.random();
    const K = kp.publicKey();
    const buyOf = (ledger: number, n: number, vault: string, signal: string, tx: string) =>
      swapEvent({ ledger, n, vault, signal, leader: K, tx, amountIn: 100n * UNIT, minOut: 400n * UNIT, usdValue: 100n * UNIT });
    const sellOf = (ledger: number, n: number, vault: string, signal: string, tx: string, amount: bigint) =>
      swapEvent({ ledger, n, vault, signal, leader: K, tx, tokenIn: XLM, tokenOut: USDC, amountIn: amount, minOut: 1n, usdValue: (amount * 30n) / 100n });
    const events = [
      vaultEvent({ ledger: 200, owner: ALICE, leader: K, vault: V1, index: 0 }),
      vaultEvent({ ledger: 201, owner: BOB, leader: K, vault: V2, index: 1 }),
      // Finished: both vaults buy (seq 1) and sell everything (seq 2).
      signalEvent({ ledger: 300, leader: K, commitment: SIG1, seq: 1 }),
      buyOf(301, 0, V1, SIG1, "done-buy-v1"),
      buyOf(301, 1, V2, SIG1, "done-buy-v2"),
      signalEvent({ ledger: 400, leader: K, commitment: SIG2, seq: 2 }),
      sellOf(401, 0, V1, SIG2, "done-sell-v1", 400n * UNIT),
      sellOf(401, 1, V2, SIG2, "done-sell-v2", 400n * UNIT),
      // Open: both buy again (seq 3); V1 sells a quarter (seq 4).
      signalEvent({ ledger: 500, leader: K, commitment: SIG3, seq: 3 }),
      buyOf(501, 0, V1, SIG3, OPEN_TXS[0]!),
      buyOf(501, 1, V2, SIG3, OPEN_TXS[1]!),
      signalEvent({ ledger: 600, leader: K, commitment: SIG4, seq: 4 }),
      sellOf(601, 0, V1, SIG4, OPEN_TXS[2]!, 100n * UNIT),
      ...(o.v2Left ? [transferEvent({ ledger: 650, vault: V2, kind: "withdraw", token: XLM, account: BOB, amount: 400n * UNIT, tx: V2_WITHDRAW })] : []),
      ...(o.v1Left ? [transferEvent({ ledger: 660, vault: V1, kind: "withdraw", token: XLM, account: ALICE, amount: 300n * UNIT, tx: "v1-withdraws-its-xlm" })] : []),
    ];
    const rpc = fakeRpc({ events });
    // Every swap filled: a buy 400 XLM, a sell 0.3 USDC per XLM.
    const fill = (n: bigint) => ({ status: "success" as const, returnValue: nativeToScVal(n, { type: "i128" }) });
    for (const tx of ["done-buy-v1", "done-buy-v2", OPEN_TXS[0]!, OPEN_TXS[1]!]) rpc.state.txs.set(tx, fill(400n * UNIT));
    for (const tx of ["done-sell-v1", "done-sell-v2"]) rpc.state.txs.set(tx, fill(120n * UNIT));
    rpc.state.txs.set(OPEN_TXS[2]!, fill(30n * UNIT));
    const chain = snapshotChain(
      { [V1]: { owner: ALICE, leader: K, usdc: 30n * UNIT, xlm: o.v1Left ? 0n : 300n * UNIT }, [V2]: { owner: BOB, leader: K, xlm: o.v2Left ? 0n : 400n * UNIT } },
      { [K]: 4 },
    );
    const store = newStore();
    if (o.v2Left === "owner_exit") {
      store.addOwnerExit({
        vault: V2,
        owner: BOB,
        asset: XLM,
        fundingAsset: USDC,
        pool: POOL,
        withdrawTx: V2_WITHDRAW,
        withdrawLedger: 650,
        withdrawAt: at(650),
        withdrawn: (400n * UNIT).toString(),
        saleTx: V2_SALE,
        saleLedger: 651,
        saleAt: at(651),
        sold: (400n * UNIT).toString(),
        received: (99n * UNIT).toString(),
        recordedAt: at(652),
      });
    }
    const snapshot = newSnapshot(chain);
    // The relay's job of the open entry: what it shows publicly is checked too.
    const job: SignalJob = {
      commitment: SIG3,
      receivedAt: 1,
      status: "done",
      leader: K,
      results: [
        { vault: V1, status: "submitted", attempts: 1, tx: OPEN_TXS[0], tokenIn: USDC, tokenOut: XLM, amountIn: "1000000000", minOut: "4000000000", amountOut: "4000000000" },
        { vault: V2, status: "submitted", attempts: 1, tx: OPEN_TXS[1], tokenIn: USDC, tokenOut: XLM, amountIn: "1000000000", minOut: "4000000000", amountOut: "4000000000" },
      ],
    };
    const relay = { get: vi.fn((c: string) => (c === SIG3 ? job : undefined)), list: () => [job], accept: vi.fn() };
    const indexer = new Indexer(DEPLOYMENT, rpc, store, snapshot, relay, { log: () => {} });
    // Owners are read from the chain on every request (no cache), as a handover needs.
    const owners = new OwnerLookup({ read: async (v) => scValToNative(await chain.read(v, "owner")) as string, ttlMs: 0 });
    const read = new ReadApi({ store, snapshot, indexer, relay, owners, feeBpsOf: (pool) => DEPLOYMENT.venues.find((v) => v.pool === pool)?.feeBps ?? null });
    while (await indexer.tick());
    await snapshot.refresh([K]);
    const sessions = new Sessions({ webOrigin: WEB, relayOrigin: "http://relay", network: "testnet" });
    const share = new SharePages({ read, webOrigin: WEB, publicOrigin: "http://relay", network: "testnet", render: () => Buffer.from("png") });
    const handler = createApi({
      relay,
      health: async () => ({ ok: true }),
      corsOrigins: parseCorsOrigins(undefined),
      rateLimit: new RateLimiter(100),
      read,
      readRateLimit: new RateLimiter(1_000),
      share,
      sessions,
    });
    const get = (url: string, token?: string) =>
      handler({ method: "GET", url, ip: "203.0.113.7", authorization: token === undefined ? undefined : `Bearer ${token}`, body: async () => "" });
    return { kp, K, read, sessions, get, chain };
  }

  it("serves a leader's closed positions to anyone, newest first, and the open ones only to its session", async () => {
    const w = await leaderWorld();
    const closed = await w.get(`/leaders/${w.K}/positions?state=closed`);
    expect(closed.status).toBe(200);
    const body = closed.body as LeaderPositions;
    expect(body).toMatchObject({ leader: w.K, state: "closed" });
    expect(body).not.toHaveProperty("holdings");
    expect(body.positions).toHaveLength(1);
    expect(body.positions[0]).toMatchObject({ state: "closed", asset: XLM, fundingAsset: USDC, vaults: 2, poolFeeBps: 100, exitedByOwner: 0, spent: "2000000000", received: "2400000000", resultPct: "20.00", avgEntryPrice: "0.2500000", avgExitPrice: "0.3000000" });
    expect(body.positions[0]!.entries.map((e) => [e.signalSeq, e.vaults])).toEqual([[1, 2]]);
    // `state` defaults to closed, never to both; anything else is refused.
    expect((await w.get(`/leaders/${w.K}/positions`)).body).toEqual(body);
    expect((await w.get(`/leaders/${w.K}/positions?state=all`)).status).toBe(400);
    expect((await w.get(`/leaders/not-an-address/positions`)).status).toBe(400);

    // Open: 401 without a token, with a forged one, and with another leader's.
    expect((await w.get(`/leaders/${w.K}/positions?state=open`)).status).toBe(401);
    expect((await w.get(`/leaders/${w.K}/positions?state=open`, "v1.AAAA.BBBB")).status).toBe(401);
    const other = await signIn(w.sessions, Keypair.random());
    const refused = await w.get(`/leaders/${w.K}/positions?state=open`, other);
    expect(refused).toMatchObject({ status: 401, body: { error: expect.stringMatching(/only to the leader/) } });
    expect(refused.body).not.toHaveProperty("positions");

    const own = await signIn(w.sessions, w.kp);
    const open = await w.get(`/leaders/${w.K}/positions?state=open`, own);
    expect(open.status).toBe(200);
    expect(open.headers["cache-control"]).toBe("no-store");
    const ob = open.body as LeaderPositions;
    expect(ob.holdings).toEqual({ [USDC]: { vaults: 1 }, [XLM]: { vaults: 2 } });
    expect(ob.positions).toHaveLength(1);
    expect(ob.positions[0]).toMatchObject({
      state: "open",
      vaults: 2,
      vaultsOpen: 2,
      spent: "2000000000",
      bought: "8000000000",
      sold: "1000000000",
      // V1 holds 300 XLM, V2 400 (snapshot), at XLM $0.25.
      holding: "7000000000",
      currentPrice: "0.2500000",
      currentValue: "1750000000",
      resultPct: "0.00",
      realizedPct: "20.00",
    });
    expect(ob.positions[0]!.exits.map((e) => [e.signalSeq, e.vaults])).toEqual([[4, 1]]);
  });

  it("says how each closed leader position ended: signal-ended first, and counts both on the public detail", async () => {
    const before = await leaderWorld({ v2Left: "owner_exit" });
    const open = (await before.get(`/leaders/${before.K}`)).body as LeaderDetail;
    expect(open).toMatchObject({ finishedTrades: 1, endedByFollowers: 0, copiedTrades: 7 });

    // Both followers leave the open trade on their own: it closes, ended by its followers.
    const w = await leaderWorld({ v2Left: "owner_exit", v1Left: true });
    const body = (await w.get(`/leaders/${w.K}/positions?state=closed`)).body as LeaderPositions;
    expect(body.positions.map((p) => [p.endedBy, p.entries.map((e) => e.signalSeq), p.resultPct])).toEqual([
      ["signal", [1], "20.00"],
      ["followers", [3], null],
    ]);
    // The followers' one closed later, yet comes after the leader's own finished trade.
    expect(body.positions[1]!.closedAt! > body.positions[0]!.closedAt!).toBe(true);
    expect(body.positions[1]).toMatchObject({ vaults: 2, exitedByOwner: 1, exitedByWithdrawal: 1 });
    for (const token of [undefined, await signIn(w.sessions, w.kp)]) {
      const detail = (await w.get(`/leaders/${w.K}`, token)).body as LeaderDetail;
      expect(detail).toMatchObject({ finishedTrades: 1, endedByFollowers: 1, copiedTrades: 7 });
    }
    // The share page counts the finished trades only, and keys its image by them.
    const page = Buffer.from((await w.get(`/l/${w.K}`)).raw!).toString("utf-8");
    expect(page).toContain("4 sealed signals, 2 vaults following, 1 finished trade, 7 copied trades.");
    expect(page).toContain(`/l/${w.K}/og.png?v=4-2-7-1`);
    expect(w.read.finishedOf(LONER)).toEqual({ finishedTrades: 0, endedByFollowers: 0 });
  });

  it("serves a vault's open positions to its owner only, and closed ones of finished leader positions to anyone", async () => {
    const w = await leaderWorld();
    const alice = await signIn(w.sessions, ALICE_KP);
    // Open: 401 for a guest, a forged token, another owner, and the leader of the vault's trades.
    expect((await w.get(`/vaults/${V1}/positions?state=open`)).status).toBe(401);
    expect((await w.get(`/vaults/${V1}/positions?state=open`, "v1.AAAA.BBBB")).status).toBe(401);
    expect((await w.get(`/vaults/${V1}/positions?state=open`, await signIn(w.sessions, BOB_KP))).status).toBe(401);
    expect((await w.get(`/vaults/${V1}/positions?state=open`, await signIn(w.sessions, w.kp))).status).toBe(401);
    const res = await w.get(`/vaults/${V1}/positions?state=open`, alice);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const open = res.body as VaultPositions;
    expect(open.positions).toHaveLength(1);
    expect(open.positions[0]).toMatchObject({ vault: V1, state: "open", holding: "3000000000", entries: [{ signalSeq: 3 }], exits: [{ signalSeq: 4, via: "signal" }], poolFeeBps: 100 });
    // Closed: anyone, the same list as the owner's while the vault has no closed trade inside an open one.
    const closed = (await w.get(`/vaults/${V1}/positions?state=closed`)).body as VaultPositions;
    expect(closed.positions.map((p) => [p.state, p.closedBy, p.resultPct])).toEqual([["closed", "signal", "20.00"]]);
    expect((await w.get(`/vaults/${V1}/positions`, alice)).body).toEqual(closed);
    // No signal commitment: only the seq.
    expect(JSON.stringify([open, closed])).not.toMatch(new RegExp(`${SIG3}|${SIG4}|${SIG1}`));
    expect((await w.get(`/vaults/${contractId(77)}/positions`)).status).toBe(404);
    expect((await w.get(`/vaults/${contractId(77)}/positions?state=open`, alice)).status).toBe(404);
    // The owner's open activity, the guest's finished trades only.
    expect(((await w.get(`/vaults/${V1}/activity`, alice)).body as Trade[]).map((t) => t.tx)).toEqual([OPEN_TXS[2], OPEN_TXS[0], "done-sell-v1", "done-buy-v1"]);
    expect(((await w.get(`/vaults/${V1}/activity`)).body as Trade[]).map((t) => t.tx)).toEqual(["done-sell-v1", "done-buy-v1"]);
  });

  it("moves the owner's rights with the vault: a handover is read from the chain, before the next snapshot", async () => {
    const w = await leaderWorld();
    const alice = await signIn(w.sessions, ALICE_KP);
    const bob = await signIn(w.sessions, BOB_KP);
    expect((await w.get(`/vaults/${V1}/positions?state=open`, alice)).status).toBe(200);
    expect((await w.get(`/vaults/${V1}/positions?state=open`, bob)).status).toBe(401);
    // Alice hands V1 to Bob on-chain; the snapshot still says Alice.
    w.chain.vaults[V1]!.owner = BOB;
    expect((await w.get(`/vaults/${V1}/positions?state=open`, alice)).status).toBe(401);
    expect((await w.get(`/vaults/${V1}/outcomes`, alice)).status).toBe(401);
    expect(((await w.get(`/vaults/${V1}/activity`, alice)).body as Trade[]).map((t) => t.tx)).not.toContain(OPEN_TXS[0]);
    expect((await w.get(`/vaults/${V1}/positions?state=open`, bob)).status).toBe(200);
    expect((await w.get(`/vaults/${V1}/outcomes`, bob)).status).toBe(200);
    // The chain cannot be read: the snapshot's owner (Alice, as last read) is used.
    w.chain.read.mockRejectedValueOnce(new Error("rpc down"));
    expect((await w.get(`/vaults/${V1}/positions?state=open`, alice)).status).toBe(200);
  });

  for (const how of ["withdrawal", "owner_exit"] as const) {
    it(`hides a vault's trade that ended by ${how} while the leader's position is still open, from anyone but the owner`, async () => {
      const w = await leaderWorld({ v2Left: how });
      const bob = await signIn(w.sessions, BOB_KP);
      // Bob's own view: the trade ended, with the wallet sale when he reported one.
      const own = (await w.get(`/vaults/${V2}/positions?state=closed`, bob)).body as VaultPositions;
      const mine = own.positions.find((p) => p.entries.some((e) => e.signalSeq === 3))!;
      expect(mine).toMatchObject({ state: "closed", closedBy: how });
      if (how === "owner_exit") {
        expect(mine.exits).toEqual([{ via: "wallet", signalSeq: null, tx: V2_SALE, withdrawTx: V2_WITHDRAW, at: at(651), sold: (400n * UNIT).toString(), received: (99n * UNIT).toString(), exact: true }]);
        expect(mine.resultPct).toBe("-1.00");
      }
      // Anyone else: only the finished leader position's trade.
      for (const token of [undefined, await signIn(w.sessions, ALICE_KP), await signIn(w.sessions, w.kp)]) {
        const closed = (await w.get(`/vaults/${V2}/positions?state=closed`, token)).body as VaultPositions;
        expect(closed.positions.map((p) => p.entries.map((e) => e.signalSeq))).toEqual([[1]]);
        const text = JSON.stringify([closed, (await w.get(`/vaults/${V2}/activity`, token)).body, (await w.get(`/vaults/${V2}/summary`, token)).body]);
        for (const tx of [OPEN_TXS[1]!, V2_SALE, mine.id]) expect(text).not.toContain(tx);
      }
      // The leader's open position counts the vault apart, and keeps the owner's sale out of its results.
      const lp = ((await w.get(`/leaders/${w.K}/positions?state=open`, await signIn(w.sessions, w.kp))).body as LeaderPositions).positions[0]!;
      expect(lp).toMatchObject({ vaults: 2, vaultsOpen: 1, exitedByWithdrawal: how === "withdrawal" ? 1 : 0, exitedByOwner: how === "owner_exit" ? 1 : 0, sold: "1000000000", realizedPct: "20.00" });
      expect(JSON.stringify(lp)).not.toContain(V2_SALE);
    });
  }

  it("never shows an open trade on a public route, at the leader level or the vault level, whatever the token", async () => {
    const w = await leaderWorld({ v2Left: "owner_exit" });
    const own = await signIn(w.sessions, w.kp);
    const openId = ((await w.get(`/leaders/${w.K}/positions?state=open`, own)).body as LeaderPositions).positions[0]!.id;
    const vaultOpenIds = [V1, V2].flatMap((v) => w.read.vaultPositions(v, "open", true).positions.map((p) => p.id));
    const insideOpen = w.read.vaultPositions(V2, "closed", true).positions.filter((p) => p.entries.some((e) => e.signalSeq === 3)).map((p) => p.id);
    expect(vaultOpenIds).toHaveLength(1);
    expect(insideOpen).toHaveLength(1);
    const routes = [
      "/index/status",
      "/leaders",
      `/leaders/${w.K}`,
      `/leaders/${w.K}/positions`,
      `/leaders/${w.K}/positions?state=closed`,
      `/leaders/${w.K}/positions?state=open`,
      "/signals",
      `/signals/${SIG3}`,
      `/l/${w.K}`,
      `/vaults?owner=${ALICE}`,
      `/vaults?owner=${BOB}`,
      ...[V1, V2].flatMap((v) => [
        `/vaults/${v}/activity`,
        `/vaults/${v}/summary`,
        `/vaults/${v}/outcomes`,
        `/vaults/${v}/positions`,
        `/vaults/${v}/positions?state=closed`,
        `/vaults/${v}/positions?state=open`,
      ]),
    ];
    // A guest, a forged token, a stranger, the leader on vault routes, and each owner on the other's vault.
    const stranger = await signIn(w.sessions, Keypair.random());
    const alice = await signIn(w.sessions, ALICE_KP);
    const bob = await signIn(w.sessions, BOB_KP);
    const viewers: [string, string | undefined, (url: string) => boolean][] = [
      ["guest", undefined, () => true],
      ["forged", "v1.AAAA.BBBB", () => true],
      ["stranger", stranger, () => true],
      ["leader", own, (url) => url.startsWith("/vaults")],
      ["alice", alice, (url) => url.startsWith(`/vaults/${V2}`)],
      ["bob", bob, (url) => url.startsWith(`/vaults/${V1}`)],
    ];
    for (const [who, token, applies] of viewers) {
      for (const url of routes.filter(applies)) {
        const res = await w.get(url, token);
        const text = res.raw !== undefined ? Buffer.from(res.raw).toString("utf-8") : JSON.stringify(res.body);
        for (const tx of [...OPEN_TXS, V2_SALE, V2_WITHDRAW]) {
          // The withdrawal itself is a public vault event (the summary lists it); the trade is not.
          if (tx === V2_WITHDRAW && url === `/vaults/${V2}/summary`) continue;
          expect(text, `${who}: ${url} shows ${tx}`).not.toContain(tx);
        }
        for (const id of [openId, ...vaultOpenIds, ...insideOpen]) expect(text, `${who}: ${url} shows an open position`).not.toContain(id);
        expect(text, `${who}: ${url} shows holdings`).not.toContain("holdings");
        expect(text, `${who}: ${url} names a vault of the open job`).not.toMatch(url.startsWith("/signals") ? new RegExp(`${V1}|${V2}`) : /^$/);
      }
    }
    // Counts stay honest: every copied swap counts, the open ones included.
    const detail = (await w.get(`/leaders/${w.K}`)).body as LeaderDetail;
    expect(detail.copiedTrades).toBe(7);
    expect(detail.recentTrades.map((t) => t.tx)).toEqual(["done-sell-v2", "done-sell-v1", "done-buy-v2", "done-buy-v1"]);
    // The leader itself sees its own trades and its own run in full.
    expect(((await w.get(`/leaders/${w.K}`, own)).body as LeaderDetail).recentTrades.map((t) => t.tx)).toEqual([OPEN_TXS[2], OPEN_TXS[1], OPEN_TXS[0], "done-sell-v2", "done-sell-v1", "done-buy-v2", "done-buy-v1"]);
    const job = (await w.get(`/signals/${SIG3}`, own)).body as { results: { vault?: string; tx?: string }[] };
    expect(job.results.map((r) => [r.vault, r.tx])).toEqual([
      [V1, OPEN_TXS[0]],
      [V2, OPEN_TXS[1]],
    ]);
    // Each owner sees its own vault's open trade.
    expect(((await w.get(`/vaults/${V1}/activity`, alice)).body as Trade[]).map((t) => t.tx)).toContain(OPEN_TXS[0]);
    expect(((await w.get(`/vaults/${V2}/positions?state=closed`, bob)).body as VaultPositions).positions.map((p) => p.id)).toContain(insideOpen[0]);
  });
});
