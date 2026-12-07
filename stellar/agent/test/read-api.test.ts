import { describe, expect, it, vi } from "vitest";


import { createApi, parseCorsOrigins, RateLimiter, type ApiRequest } from "../src/http.js";
import { Indexer } from "../src/indexer.js";
import { IdentityVerifier } from "../src/identity.js";
import { ReadApi, type LeaderDetail, type ReadApiOptions, type LeaderSummary, type OwnedVault, type Trade, type VaultSummary } from "../src/read-api.js";
import type { RawEvent } from "../src/indexer.js";
import type { SignalJob } from "../src/relay.js";
import { contractId, DEPLOYMENT, LEADER, OTHER_LEADER, USDC, XLM } from "./fakes.js";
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

const ALICE = "GBEFRRTN7A5C47S243CK4FHBHOXNNMZECPBGJABMEOSFHSIPWPXDYE3H";
const BOB = "GB4V3MKXUF2MVNV3D3UKYE6YSG5TZ6D35GYXHLR6CAFGCXEC5LFMI3D5";
/** A leader with signals and no followers. */
const LONER = "GAAA4X5NKXYJCXSBFPBGSBJZAXJC6YOTEGKE6XND2EEFLVINP3WZKYNN";
const [V1, V2, V3, LATE] = [contractId(11), contractId(12), contractId(13), contractId(14)];
const SIG_A = "aa".repeat(32);
const SIG_B = "bb".repeat(32);
const SIG_C = "cc".repeat(32);
const WEB = "http://localhost:5174";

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
  const read = new ReadApi({ store, snapshot, indexer, relay, identity: opts.identity });
  const sync = async () => {
    while (await indexer.tick());
    await snapshot.refresh(store.signals.map((s) => s.leader));
  };
  return { rpc, chain, store, snapshot, indexer, read, sync, vaults: vaults as Record<string, ChainVault>, jobs };
}

function api(read: ReadApi, perMinute = 300) {
  const handler = createApi({
    relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
    health: async () => ({ ok: true }),
    corsOrigins: parseCorsOrigins(undefined),
    rateLimit: new RateLimiter(2),
    read,
    readRateLimit: new RateLimiter(perMinute),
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
    const w = world({ jobs: [job] });
    await w.sync();
    const res = await api(w.read)(`/leaders/${LEADER}`);
    expect(res.status).toBe(200);
    const body = res.body as LeaderDetail;
    expect(body).toMatchObject({ address: LEADER, signals: 2, followers: 2, copiedTrades: 3 });
    expect(body.recentSignals.map((s) => [s.commitment, s.seq, s.vaults])).toEqual([
      [SIG_B, 2, { submitted: 1, skipped: 1, failed: 1, source: "relay" }],
      [SIG_A, 1, { submitted: 2, skipped: null, failed: null, source: "chain" }],
    ]);
    expect(body.recentTrades.map((t) => [t.vault, t.signal, t.tx, t.amountIn, t.amountOut, t.minOut])).toEqual([
      // The chain lookup gave no output; the relay's own result has it.
      [V1, SIG_B, "t3", "500", "3900", "3500"],
      [V2, SIG_A, "t2", "500", null, "3500"],
      [V1, SIG_A, "t1", "500", null, "3500"],
    ]);
    expect(body.recentTrades[0]).toMatchObject({ tokenIn: USDC, tokenOut: XLM, ledger: 401, leader: LEADER });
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
      recentSignals: [],
      recentTrades: [],
    });
    expect((await get("/leaders/not-an-address")).status).toBe(400);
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

  it("shows one vault's copied trades, and refuses addresses that are not factory vaults", async () => {
    const w = world();
    await w.sync();
    const get = api(w.read);
    const res = await get(`/vaults/${V1}/activity`);
    expect(res.status).toBe(200);
    expect((res.body as Trade[]).map((t) => [t.signal, t.tx])).toEqual([
      [SIG_B, "t3"],
      [SIG_A, "t1"],
    ]);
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
