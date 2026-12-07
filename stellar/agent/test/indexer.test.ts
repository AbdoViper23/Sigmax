import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nativeToScVal } from "@stellar/stellar-sdk";
import { writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Indexer, type IndexerOptions } from "../src/indexer.js";
import { ReadApi } from "../src/read-api.js";
import type { SignalJob } from "../src/relay.js";
import { contractId, DEPLOYMENT, LEADER, OTHER_LEADER, USDC, XLM } from "./fakes.js";
import {
  at,
  eventId,
  fakeRpc,
  newSnapshot,
  newStore,
  signalEvent,
  snapshotChain,
  swapEvent,
  transferEvent,
  vaultEvent,
  type FakeRpc,
  type FakeSnapshotChain,
} from "./index-fakes.js";

const OWNER = "GBEFRRTN7A5C47S243CK4FHBHOXNNMZECPBGJABMEOSFHSIPWPXDYE3H";
const [V1, V2, ROGUE] = [contractId(11), contractId(12), contractId(99)];
const SIG_A = "aa".repeat(32);
const SIG_B = "bb".repeat(32);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sigmax-indexer-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function setup(rpc: FakeRpc, chain: FakeSnapshotChain, opts: IndexerOptions & { file?: string; relay?: { list: (n?: number) => SignalJob[] } } = {}) {
  const store = newStore(opts.file ?? join(dir, "index.json"));
  const snapshot = newSnapshot(chain);
  const indexer = new Indexer(DEPLOYMENT, rpc, store, snapshot, opts.relay, { log: () => {}, pollIntervalMs: 1, ...opts });
  return { store, snapshot, indexer };
}

/** Run ticks until the indexer has read up to the RPC's latest ledger. */
async function catchUp(indexer: Indexer) {
  for (let i = 0; i < 100 && (await indexer.tick()); i++);
}

const history = () => [
  vaultEvent({ ledger: 200, owner: OWNER, leader: LEADER, vault: V1, index: 0 }),
  vaultEvent({ ledger: 201, owner: OWNER, leader: LEADER, vault: V2, index: 1 }),
  signalEvent({ ledger: 300, leader: LEADER, commitment: SIG_A, seq: 1 }),
  swapEvent({ ledger: 302, vault: V1, signal: SIG_A, leader: LEADER }),
  swapEvent({ ledger: 302, n: 1, vault: V2, signal: SIG_A, leader: LEADER }),
  // A look-alike event from a contract that is not a factory vault.
  swapEvent({ ledger: 303, vault: ROGUE, signal: SIG_A, leader: LEADER }),
  // A look-alike signal from a contract that is not the registry.
  signalEvent({ ledger: 304, leader: OTHER_LEADER, commitment: SIG_B, seq: 1, contract: ROGUE }),
];

describe("indexer", () => {
  it("stores the three kinds of event and drops look-alikes from other contracts", async () => {
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const { store, indexer } = setup(rpc, chain);

    await catchUp(indexer);

    expect(indexer.caughtUp).toBe(true);
    expect(store.signals.map((s) => [s.leader, s.commitment, s.seq])).toEqual([[LEADER, SIG_A, 1]]);
    expect(store.vaults.map((v) => [v.vault, v.owner, v.leader, v.index])).toEqual([
      [V1, OWNER, LEADER, 0],
      [V2, OWNER, LEADER, 1],
    ]);
    expect(store.swaps.map((s) => [s.vault, s.signal, s.leader, s.amountIn, s.minOut])).toEqual([
      [V1, SIG_A, LEADER, "500", "3500"],
      [V2, SIG_A, LEADER, "500", "3500"],
    ]);
    expect(store.swapsOf(LEADER)).toBe(2);
    // The whole retained range was read once, starting just above the oldest ledger.
    expect(rpc.events.mock.calls[0]![0].startLedger).toBe(112);
    expect(store.nextLedger).toBe(1_001);
  });

  it("saves its position and events, and resumes from them after a restart without duplicates", async () => {
    const file = join(dir, "index.json");
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const first = setup(rpc, chain, { file });
    await catchUp(first.indexer);
    await first.indexer.stop();

    const saved = JSON.parse(await readFile(file, "utf-8")) as { nextLedger: number; swaps: unknown[] };
    expect(saved.nextLedger).toBe(1_001);
    expect(saved.swaps).toHaveLength(2);
    // No temporary file is left beside it.
    expect(await readdir(dir)).toEqual(["index.json"]);

    rpc.state.latest = 1_200;
    rpc.state.events.push(swapEvent({ ledger: 1_100, vault: V1, signal: SIG_B, leader: LEADER }));
    rpc.events.mockClear();
    const second = setup(rpc, chain, { file });
    expect(await second.store.load()).toMatch(/loaded 1 signals, 2 vaults, 2 swaps, 0 deposits and withdrawals, 0 signals with per-vault outcomes, 0 owners' exits; next ledger 1001$/);
    await catchUp(second.indexer);

    // One window: registry and factory, then the vaults' swaps.
    expect(rpc.events.mock.calls.map((c) => c[0].startLedger)).toEqual([1_001, 1_001]);
    expect(second.store.swaps.map((s) => s.signal)).toEqual([SIG_A, SIG_A, SIG_B]);
    expect(second.store.swapsOf(LEADER)).toBe(3);
  });

  it("ignores a data file written for another deployment", async () => {
    const file = join(dir, "index.json");
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const first = setup(rpc, chain, { file });
    await catchUp(first.indexer);
    await first.indexer.stop();

    const { IndexStore } = await import("../src/index-store.js");
    const other = new IndexStore({ network: "testnet", signalRegistry: contractId(50), vaultFactory: contractId(51) }, file);
    expect(await other.load()).toMatch(/another deployment/);
    expect(other.nextLedger).toBeNull();
  });

  it("stores an event the RPC returns twice only once", async () => {
    const events = [
      signalEvent({ ledger: 300, leader: LEADER, commitment: SIG_A, seq: 1 }),
      swapEvent({ ledger: 301, vault: V1, signal: SIG_A, leader: LEADER }),
      swapEvent({ ledger: 301, n: 1, vault: V2, signal: SIG_A, leader: LEADER }),
      swapEvent({ ledger: 301, n: 2, vault: V2, signal: SIG_B, leader: LEADER }),
    ];
    const rpc = fakeRpc({ events });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    // Pages of two: the second page starts again at ledger 301 and returns its first event again;
    // ledger 301 fills that page too, so it is read once more on its own, at the largest page.
    const { store, indexer } = setup(rpc, chain, { pageLimit: 2 });

    await catchUp(indexer);

    expect(store.swaps.map((s) => s.id)).toEqual([eventId(301, 0), eventId(301, 1), eventId(301, 2)]);
    expect(store.swapsOf(LEADER)).toBe(3);
    const swapCalls = rpc.events.mock.calls.filter((c) => c[0].filters.some((f) => f.topics));
    expect(swapCalls.map((c) => [c[0].startLedger, c[0].endLedger, c[0].limit])).toEqual([
      [112, 1_001, 2],
      [301, 1_001, 2],
      [301, 302, 10_000],
      [302, 1_001, 2],
    ]);
  });

  it("halves its ledger window when the RPC finds a request too expensive", async () => {
    const rpc = fakeRpc({ events: history(), maxScan: 300 });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const { store, indexer } = setup(rpc, chain, { maxWindow: 1_000 });

    await catchUp(indexer);

    expect(store.swaps).toHaveLength(2);
    expect(store.nextLedger).toBe(1_001);
    const widths = rpc.events.mock.calls.map((c) => c[0].endLedger - c[0].startLedger);
    expect(widths.slice(0, 3)).toEqual([889, 500, 250]);
    // After a refusal the window stays at the size that worked instead of doubling straight back.
    expect(Math.max(...widths.slice(3))).toBe(250);
  });

  it("records a gap when it was down longer than the RPC keeps events", async () => {
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const { store, indexer } = setup(rpc, chain);
    await catchUp(indexer);

    rpc.state.oldest = 5_000;
    rpc.state.latest = 6_000;
    await catchUp(indexer);

    expect(store.gaps).toEqual([{ fromLedger: 1_001, toLedger: 5_012 }]);
    expect(store.nextLedger).toBe(6_001);
    expect(store.historyFrom).toBe(112);
  });

  it("reads the swaps of a vault created in the same window it trades in", async () => {
    const vaults: Record<string, { owner: string; leader: string }> = { [V1]: { owner: OWNER, leader: LEADER } };
    const rpc = fakeRpc({ events: [swapEvent({ ledger: 400, vault: V1, signal: SIG_A, leader: LEADER })] });
    const chain = snapshotChain(vaults);
    const { store, indexer } = setup(rpc, chain);
    await catchUp(indexer);
    expect(store.swaps).toHaveLength(1);

    vaults[V2] = { owner: OWNER, leader: LEADER };
    rpc.state.latest = 1_100;
    rpc.state.events.push(vaultEvent({ ledger: 1_040, owner: OWNER, leader: LEADER, vault: V2, index: 1 }));
    rpc.state.events.push(swapEvent({ ledger: 1_050, vault: V2, signal: SIG_A, leader: LEADER }));
    await catchUp(indexer);

    expect(store.swaps.map((s) => s.vault)).toEqual([V1, V2]);
    const last = rpc.events.mock.calls.at(-1)![0];
    expect(last.filters).toEqual([expect.objectContaining({ contractIds: [V1, V2] })]);
  });

  it("reads a new vault's swaps even when the factory index read lags its creation event", async () => {
    const vaults: Record<string, { owner: string; leader: string }> = { [V1]: { owner: OWNER, leader: LEADER } };
    const rpc = fakeRpc({
      events: [
        vaultEvent({ ledger: 200, owner: OWNER, leader: LEADER, vault: V1, index: 0 }),
        vaultEvent({ ledger: 500, owner: OWNER, leader: LEADER, vault: V2, index: 1 }),
        swapEvent({ ledger: 510, vault: V2, signal: SIG_A, leader: LEADER }),
      ],
    });
    // The chain's index has V2, but every index read comes from a node that has not seen it.
    const chain = snapshotChain(vaults);
    chain.vaultCount.mockResolvedValue(1);
    chain.vaultPage.mockResolvedValue([V1]);
    vaults[V2] = { owner: OWNER, leader: LEADER };
    const { store, snapshot, indexer } = setup(rpc, chain);

    await catchUp(indexer);

    expect(snapshot.vaults).toEqual([V1]);
    expect(store.swaps.map((s) => s.vault)).toEqual([V2]);
  });

  it("asks for at most 5 vaults per filter and 5 filters per request", async () => {
    const vaults: Record<string, { owner: string; leader: string }> = {};
    for (let i = 0; i < 27; i++) vaults[contractId(100 + i)] = { owner: OWNER, leader: LEADER };
    const rpc = fakeRpc({ events: [swapEvent({ ledger: 400, vault: contractId(126), signal: SIG_A, leader: LEADER })] });
    const { store, indexer } = setup(rpc, snapshotChain(vaults));
    await catchUp(indexer);

    const swapCalls = rpc.events.mock.calls.filter((c) => c[0].filters.some((f) => f.topics));
    expect(swapCalls.map((c) => c[0].filters.map((f) => f.contractIds!.length))).toEqual([[5, 5, 5, 5, 5], [2]]);
    expect(store.swaps.map((s) => s.vault)).toEqual([contractId(126)]);
  });

  it("past maxVaultsByContract, reads swaps by topic and still drops look-alikes", async () => {
    const vaults: Record<string, { owner: string; leader: string }> = { [V1]: { owner: OWNER, leader: LEADER } };
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain(vaults);
    const { store, indexer } = setup(rpc, chain, { maxVaultsByContract: 0 });
    // V2 joins the factory index only after the indexer first read it.
    chain.vaultCount.mockResolvedValueOnce(1);
    vaults[V2] = { owner: OWNER, leader: LEADER };
    await catchUp(indexer);

    const swapCalls = rpc.events.mock.calls.filter((c) => c[0].filters.some((f) => f.topics));
    // Swaps, deposits and withdrawals, by topic from any contract, in one filter.
    expect(swapCalls[0]![0].filters).toEqual([
      { type: "contract", topics: [[expect.any(String), "*", "*"], [expect.any(String), "*"], [expect.any(String), "*"]] },
    ]);
    expect(store.swaps.map((s) => s.vault)).toEqual([V1, V2]);
  });

  it("looks up each swap's output, keeping it only when it is at least the minimum", async () => {
    const rpc = fakeRpc({
      events: [
        swapEvent({ ledger: 400, vault: V1, signal: SIG_A, leader: LEADER, tx: "ok" }),
        swapEvent({ ledger: 401, vault: V2, signal: SIG_A, leader: LEADER, tx: "short" }),
        swapEvent({ ledger: 402, vault: V1, signal: SIG_B, leader: LEADER, tx: "gone" }),
      ],
    });
    rpc.state.txs.set("ok", { status: "success", returnValue: nativeToScVal(4_000n, { type: "u128" }) });
    rpc.state.txs.set("short", { status: "success", returnValue: nativeToScVal(10n, { type: "u128" }) });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const { store, indexer } = setup(rpc, chain, { fillTries: 2 });

    await catchUp(indexer);
    expect(store.swaps.map((s) => [s.tx, s.amountOut, s.fillPending ?? false])).toEqual([
      ["ok", "4000", false],
      ["short", null, false],
      ["gone", null, true],
    ]);

    await indexer.tick();
    expect(store.swaps[2]).toMatchObject({ amountOut: null });
    expect(store.swaps[2]!.fillPending).toBeUndefined();
    expect(rpc.transaction.mock.calls.filter(([h]) => h === "gone")).toHaveLength(2);
  });

  it("keeps the per-vault counts of runs the relay finished", async () => {
    const rpc = fakeRpc({ events: [signalEvent({ ledger: 300, leader: LEADER, commitment: SIG_A, seq: 1 })] });
    const job: SignalJob = {
      commitment: SIG_A,
      receivedAt: 1,
      status: "partial",
      results: [
        { vault: V1, status: "submitted", attempts: 1 },
        { vault: V2, status: "skipped", attempts: 0 },
        { vault: ROGUE, status: "failed", attempts: 3 },
      ],
    };
    const { store, indexer } = setup(rpc, snapshotChain({}), { relay: { list: () => [job] } });

    await catchUp(indexer);

    expect(store.run(SIG_A)).toEqual({ submitted: 1, skipped: 1, failed: 1 });
  });

  it("backs off after RPC errors, recovers, and stops cleanly", async () => {
    const rpc = fakeRpc({ events: history() });
    rpc.ledgers.mockRejectedValueOnce(new Error("fetch failed")).mockRejectedValueOnce(new Error("fetch failed"));
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const lines: string[] = [];
    const { store, indexer } = setup(rpc, chain, { log: (l) => lines.push(l), maxBackoffMs: 5, snapshotIntervalMs: 60_000 });

    indexer.start();
    await vi.waitFor(() => expect(indexer.ready).toBe(true), { timeout: 2_000, interval: 5 });
    await indexer.stop();

    expect(lines.filter((l) => l.includes("fetch failed"))).toHaveLength(2);
    expect(store.swaps).toHaveLength(2);
    const calls = rpc.ledgers.mock.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(rpc.ledgers.mock.calls.length).toBe(calls);
    expect(JSON.parse(await readFile(join(dir, "index.json"), "utf-8")).nextLedger).toBe(1_001);
  });

  it("stores the vaults' deposits and withdrawals with their swaps, in the same requests, and keeps the net per token", async () => {
    const events = [
      ...history(),
      transferEvent({ ledger: 210, vault: V1, kind: "deposit", account: OWNER, amount: 1_000n }),
      transferEvent({ ledger: 211, vault: V1, kind: "deposit", token: XLM, account: OWNER, amount: 400n }),
      transferEvent({ ledger: 305, vault: V1, kind: "withdraw", account: OTHER_LEADER, amount: 300n }),
      transferEvent({ ledger: 306, vault: V2, kind: "withdraw", account: OWNER, amount: 50n }),
      // A look-alike deposit from a contract that is not a factory vault.
      transferEvent({ ledger: 307, vault: ROGUE, kind: "deposit", account: OWNER, amount: 9_999n }),
    ];
    const rpc = fakeRpc({ events });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const { store, indexer } = setup(rpc, chain);
    await catchUp(indexer);

    expect(store.transfers.map((t) => [t.vault, t.kind, t.token, t.account, t.amount, t.ledger])).toEqual([
      [V1, "deposit", USDC, OWNER, "1000", 210],
      [V1, "deposit", XLM, OWNER, "400", 211],
      [V1, "withdraw", USDC, OTHER_LEADER, "300", 305],
      [V2, "withdraw", USDC, OWNER, "50", 306],
    ]);
    expect(store.transfers[0]).toMatchObject({ at: at(210), tx: `deposit-${V1.slice(0, 6)}-210-0` });
    expect(store.netOf(V1)).toEqual({ [USDC]: "700", [XLM]: "400" });
    // Withdrawn without a deposit on record (funded by plain transfer): negative.
    expect(store.netOf(V2)).toEqual({ [USDC]: "-50" });
    expect(store.netOf(ROGUE)).toEqual({});
    expect(store.swaps).toHaveLength(2);
    // Still one request per window for the registry and factory and one for the vaults.
    expect(rpc.events.mock.calls).toHaveLength(2);
    expect(store.transfersFrom).toBe(112);
    expect(store.transfersFromAt).toBe(at(112));
  });

  it("stores a deposit the RPC returns twice, or reads again after a restart, only once", async () => {
    const file = join(dir, "index.json");
    const dup = transferEvent({ ledger: 301, vault: V1, kind: "deposit", account: OWNER, amount: 1_000n });
    const rpc = fakeRpc({ events: [...history(), dup] });
    rpc.events.mockImplementation(async (req) => {
      const page = rpc.state.events
        .filter((e) => e.ledger >= req.startLedger && e.ledger < req.endLedger && (!req.filters[0]!.contractIds || req.filters.some((f) => f.contractIds!.includes(e.contractId))))
        .filter((e) => req.filters.some((f) => !f.topics || f.topics.some((t) => t.length === e.topic!.length && t.every((seg, i) => seg === "*" || seg === e.topic![i]))))
        .sort((a, b) => a.id.localeCompare(b.id));
      // The deposit comes back twice in the same page.
      return page.flatMap((e) => (e.id === dup.id ? [e, e] : [e]));
    });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const first = setup(rpc, chain, { file });
    await catchUp(first.indexer);
    await first.indexer.stop();
    expect(first.store.transfers).toHaveLength(1);
    expect(first.store.netOf(V1)).toEqual({ [USDC]: "1000" });

    // After a restart the store refuses the same event again, from the main cursor or the back-fill.
    const second = setup(rpc, chain, { file });
    await second.store.load();
    expect(second.store.addTransfer({ ...first.store.transfers[0]! })).toBe(false);
    expect(second.store.addTransfer({ ...first.store.transfers[0]! }, true)).toBe(false);
    rpc.state.latest = 1_100;
    await catchUp(second.indexer);
    expect(second.store.transfers).toHaveLength(1);
    expect(second.store.netOf(V1)).toEqual({ [USDC]: "1000" });
  });

  it("migrates a schema 1 data file: keeps its history and back-fills deposits and withdrawals before serving", async () => {
    const file = join(dir, "index.json");
    const transfers = [
      // Before the oldest ledger the RPC still keeps when the new version starts: lost.
      transferEvent({ ledger: 140, vault: V1, kind: "deposit", account: OWNER, amount: 7n }),
      transferEvent({ ledger: 250, vault: V1, kind: "deposit", account: OWNER, amount: 1_000n }),
      transferEvent({ ledger: 650, vault: V1, kind: "withdraw", account: OWNER, amount: 400n }),
      transferEvent({ ledger: 900, vault: V2, kind: "deposit", token: XLM, account: OWNER, amount: 30n }),
    ];
    const V3 = contractId(13);
    // V3 is created inside the schema 1 history, but before the ledgers the back-fill can still read.
    const early = vaultEvent({ ledger: 130, owner: OWNER, leader: LEADER, vault: V3, index: 2 });
    const rpc = fakeRpc({ events: [...history(), early, ...transfers] });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER }, [V3]: { owner: OWNER, leader: LEADER } });

    // A schema 1 file, as the previous version wrote it after reading ledgers 112 to 1,000.
    const old = setup(rpc, chain, { file });
    await catchUp(old.indexer);
    await old.indexer.stop();
    const v2 = JSON.parse(await readFile(file, "utf-8")) as Record<string, unknown>;
    const { transfers: _t, netByVault: _n, transfersFrom: _f, transfersFromAt: _a, backfill: _b, ...v1 } = v2;
    await writeFile(file, JSON.stringify({ ...v1, schema: 1, lastEventId: eventId(304) }));

    rpc.state.oldest = 150;
    rpc.state.latest = 1_100;
    rpc.state.events.push(transferEvent({ ledger: 1_050, vault: V2, kind: "withdraw", token: XLM, account: OWNER, amount: 10n }));
    rpc.events.mockClear();
    const next = setup(rpc, chain, { file, maxWindow: 300, maxRequestsPerTick: 1 });
    expect(await next.store.load()).toMatch(/loaded 1 signals, 3 vaults, 2 swaps, 0 deposits and withdrawals, 0 signals with per-vault outcomes, 0 owners' exits; next ledger 1001; migrated from schema 1, deposits and withdrawals to be back-filled; then from schema 2.*; then from schema 3/);
    await next.snapshot.refresh();

    // The first tick reads one back-fill window and is not caught up: the read API keeps answering 503.
    expect(await next.indexer.tick()).toBe(true);
    expect(next.store.backfill).toMatchObject({ next: 462, until: 1_001 });
    expect(next.indexer.caughtUp).toBe(false);
    expect(next.indexer.ready).toBe(false);
    expect(rpc.events.mock.calls[0]![0]).toMatchObject({ startLedger: 162, endLedger: 462 });
    // Deposits and withdrawals only, and only from the factory's vaults.
    expect(rpc.events.mock.calls[0]![0].filters).toEqual([{ type: "contract", contractIds: [V1, V2, V3], topics: [[expect.any(String), "*"], [expect.any(String), "*"]] }]);

    // A restart in the middle resumes the back-fill where it stopped.
    await next.indexer.stop();
    const resumed = setup(rpc, chain, { file, maxWindow: 300 });
    expect(await resumed.store.load()).toMatch(/1 deposits and withdrawals, 0 signals with per-vault outcomes, 0 owners' exits; next ledger 1001$/);
    expect(resumed.store.backfill).toMatchObject({ next: 462, until: 1_001 });
    await resumed.snapshot.refresh();
    await catchUp(resumed.indexer);

    expect(resumed.indexer.ready).toBe(true);
    expect(resumed.store.backfill).toBeNull();
    expect(resumed.store.transfers.map((t) => [t.vault, t.kind, t.amount, t.ledger])).toEqual([
      [V1, "deposit", "1000", 250],
      [V1, "withdraw", "400", 650],
      [V2, "deposit", "30", 900],
      [V2, "withdraw", "10", 1_050],
    ]);
    expect(resumed.store.netOf(V1)).toEqual({ [USDC]: "600" });
    expect(resumed.store.netOf(V2)).toEqual({ [XLM]: "20" });
    // The schema 1 history is kept whole, and the main cursor moved on from where it was.
    expect(resumed.store.signals).toHaveLength(1);
    expect(resumed.store.vaults.map((v) => v.ledger)).toEqual([130, 200, 201]);
    expect(resumed.store.swaps).toHaveLength(2);
    expect(resumed.store.swapsOf(LEADER)).toBe(2);
    expect(resumed.store.historyFrom).toBe(112);
    expect(resumed.store.nextLedger).toBe(1_101);
    // Deposits and withdrawals are known from the back-fill's first ledger on.
    expect(resumed.store.transfersFrom).toBe(162);
    expect(resumed.store.transfersFromAt).toBe(at(162));
    const read = new ReadApi({ store: resumed.store, snapshot: resumed.snapshot, indexer: resumed.indexer });
    expect(read.summary(V1)).toMatchObject({ netDeposited: { [USDC]: "600" }, historyComplete: true, since: at(162) });
    expect(read.summary(V3)).toMatchObject({ netDeposited: {}, historyComplete: false, since: at(162) });

    await resumed.indexer.stop();
    const saved = JSON.parse(await readFile(file, "utf-8")) as { schema: number; backfill: unknown; transfers: unknown[] };
    expect(saved).toMatchObject({ schema: 4, backfill: null, outcomes: {}, ownerExits: [] });
    expect(saved.transfers).toHaveLength(4);
  });

  it("migrates a schema 1 file that never read a ledger without a back-fill", async () => {
    const file = join(dir, "index.json");
    const { STAMP } = await import("./index-fakes.js");
    await writeFile(
      file,
      JSON.stringify({ schema: 1, ...STAMP, historyFrom: null, nextLedger: null, lastEventId: null, signals: [], vaults: [], swaps: [], swapsByLeader: {}, signalsByLeader: {}, runs: {}, gaps: [] }),
    );
    const rpc = fakeRpc({ events: [transferEvent({ ledger: 500, vault: V1, kind: "deposit", account: OWNER, amount: 5n })] });
    const { store, indexer } = setup(rpc, snapshotChain({ [V1]: { owner: OWNER, leader: LEADER } }), { file });
    expect(await store.load()).toMatch(/migrated/);
    expect(store.backfill).toBeNull();
    await catchUp(indexer);
    expect(store.transfers).toHaveLength(1);
    expect(store.transfersFrom).toBe(112);
  });

  it("keeps each vault's outcome of a relay run as codes, and serves them after a restart without the job", async () => {
    const file = join(dir, "index.json");
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const t = Date.parse("2026-12-05T08:00:00Z");
    const job: SignalJob = {
      commitment: SIG_A,
      receivedAt: t - 9_000,
      status: "done",
      finishedAt: t + 9_000,
      results: [
        { vault: V1, status: "submitted", attempts: 1, tx: "x1", at: t },
        { vault: V2, status: "skipped", attempts: 1, reason: "asset XLM is not in the vault policy" },
      ],
    };
    const first = setup(rpc, chain, { file, relay: { list: () => [job] } });
    await catchUp(first.indexer);
    await first.indexer.stop();

    const raw = await readFile(file, "utf-8");
    expect(JSON.parse(raw)).toMatchObject({
      schema: 4,
      runs: { [SIG_A]: { submitted: 1, skipped: 1, failed: 0 } },
      outcomes: {
        [SIG_A]: {
          [V1]: { status: "copied", reason: null, at: new Date(t).toISOString() },
          // No time of its own: the job's finish.
          [V2]: { status: "skipped", reason: "unsupported", at: new Date(t + 9_000).toISOString() },
        },
      },
    });
    expect(raw).not.toMatch(/vault policy|XLM is/);

    // A restart: the relay has no jobs any more.
    const second = setup(rpc, chain, { file });
    expect(await second.store.load()).toMatch(/1 signals with per-vault outcomes/);
    await catchUp(second.indexer);
    await second.snapshot.refresh();
    const read = new ReadApi({ store: second.store, snapshot: second.snapshot, indexer: second.indexer });
    expect(read.outcomes(V2)).toEqual([{ signal: SIG_A, signalSeq: 1, status: "skipped", reason: "unsupported", at: new Date(t + 9_000).toISOString() }]);
    expect(read.leader(LEADER).recentSignals[0]).toMatchObject({ vaults: { submitted: 1, skipped: 1, failed: 0, source: "relay" }, reasons: { unsupported: 1 } });
  });

  it("writes the outcome of a run that finished after the last poll when it stops", async () => {
    const file = join(dir, "index.json");
    const jobs: SignalJob[] = [];
    const { indexer } = setup(fakeRpc({ events: history() }), snapshotChain({}), { file, relay: { list: () => jobs } });
    await catchUp(indexer);
    jobs.push({ commitment: SIG_A, receivedAt: 1, status: "partial", finishedAt: 2, results: [{ vault: V1, status: "failed", attempts: 3, reason: "boom", at: 2 }] });
    await indexer.stop();
    const saved = JSON.parse(await readFile(file, "utf-8")) as { outcomes: Record<string, unknown> };
    expect(saved.outcomes[SIG_A]).toEqual({ [V1]: { status: "failed", reason: "other", at: new Date(2).toISOString() } });
  });

  it("replaces a signal's outcomes when a re-run finishes, and leaves the file alone when nothing changed", async () => {
    const job: SignalJob = { commitment: SIG_A, receivedAt: 1, status: "partial", finishedAt: 5, results: [{ vault: V1, status: "failed", attempts: 3, at: 5 }] };
    const { store, indexer } = setup(fakeRpc({ events: history() }), snapshotChain({}), { relay: { list: () => [job] } });
    await catchUp(indexer);
    expect(store.outcomesOf(SIG_A)).toEqual({ [V1]: { status: "failed", reason: "other", at: new Date(5).toISOString() } });
    // Unchanged: not written again (the same object stays).
    const kept = store.outcomesOf(SIG_A);
    await indexer.tick();
    expect(store.outcomesOf(SIG_A)).toBe(kept);

    Object.assign(job, { status: "done", finishedAt: 9, results: [{ vault: V1, status: "submitted", attempts: 1, at: 9 }] });
    await indexer.tick();
    expect(store.outcomesOf(SIG_A)).toEqual({ [V1]: { status: "copied", reason: null, at: new Date(9).toISOString() } });
  });

  it("migrates a schema 2 file whole: runs before the migration keep their counts and have no outcomes", async () => {
    const file = join(dir, "index.json");
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const job: SignalJob = { commitment: SIG_A, receivedAt: 1, status: "done", finishedAt: 2, results: [{ vault: V1, status: "submitted", attempts: 1 }] };
    const first = setup(rpc, chain, { file, relay: { list: () => [job] } });
    await catchUp(first.indexer);
    await first.indexer.stop();
    // The same file as the previous version wrote it: schema 2, no outcomes.
    const v2 = JSON.parse(await readFile(file, "utf-8")) as Record<string, unknown>;
    delete v2.outcomes;
    await writeFile(file, JSON.stringify({ ...v2, schema: 2 }));

    const next = setup(rpc, chain, { file });
    expect(await next.store.load()).toMatch(/loaded 1 signals, 2 vaults, 2 swaps, 0 deposits and withdrawals, 0 signals with per-vault outcomes, 0 owners' exits; next ledger 1001; migrated from schema 2.*; then from schema 3/);
    expect(next.store.run(SIG_A)).toEqual({ submitted: 1, skipped: 0, failed: 0 });
    expect(next.store.outcomesOf(SIG_A)).toBeUndefined();
    await catchUp(next.indexer);
    await next.snapshot.refresh();
    const read = new ReadApi({ store: next.store, snapshot: next.snapshot, indexer: next.indexer });
    const [signal] = read.leader(LEADER).recentSignals;
    expect(signal!.vaults).toEqual({ submitted: 1, skipped: 0, failed: 0, source: "relay" });
    expect(signal).not.toHaveProperty("reasons");
    expect(read.outcomes(V1)).toEqual([]);
    expect(next.store.swaps).toHaveLength(2);
    // Both swaps are buys of positions still open: not listed publicly.
    expect(read.leader(LEADER).recentTrades).toEqual([]);
    await next.indexer.stop();
    expect(JSON.parse(await readFile(file, "utf-8"))).toMatchObject({ schema: 4, outcomes: {}, ownerExits: [], runs: { [SIG_A]: { submitted: 1 } } });
  });

  it("migrates a schema 3 file whole with no owners' exits, and keeps exits recorded after it across a restart", async () => {
    const file = join(dir, "index.json");
    const rpc = fakeRpc({ events: history() });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER }, [V2]: { owner: OWNER, leader: LEADER } });
    const job: SignalJob = { commitment: SIG_A, receivedAt: 1, status: "done", finishedAt: 2, results: [{ vault: V1, status: "submitted", attempts: 1, at: 2 }] };
    const first = setup(rpc, chain, { file, relay: { list: () => [job] } });
    await catchUp(first.indexer);
    await first.indexer.stop();
    // The same file as the previous version wrote it: schema 3, no owners' exits.
    const v3 = JSON.parse(await readFile(file, "utf-8")) as Record<string, unknown>;
    delete v3.ownerExits;
    await writeFile(file, JSON.stringify({ ...v3, schema: 3 }));

    const next = setup(rpc, chain, { file });
    expect(await next.store.load()).toMatch(/loaded 1 signals, 2 vaults, 2 swaps, 0 deposits and withdrawals, 1 signals with per-vault outcomes, 0 owners' exits; next ledger 1001; migrated from schema 3/);
    expect(next.store.outcomesOf(SIG_A)).toEqual({ [V1]: { status: "copied", reason: null, at: new Date(2).toISOString() } });
    expect(next.store.ownerExits).toEqual([]);
    const exit = {
      vault: V1,
      owner: OWNER,
      asset: XLM,
      fundingAsset: USDC,
      pool: "CPOOL",
      withdrawTx: "a".repeat(64),
      withdrawLedger: 1_000,
      withdrawAt: new Date(1_000).toISOString(),
      withdrawn: "5",
      saleTx: "b".repeat(64),
      saleLedger: 1_001,
      saleAt: new Date(6_000).toISOString(),
      sold: "5",
      received: "1",
      recordedAt: new Date(7_000).toISOString(),
    };
    expect(next.store.addOwnerExit(exit)).toBe(exit);
    // Each transaction backs one exit: either hash again gives the kept record back.
    expect(next.store.addOwnerExit({ ...exit, saleTx: "c".repeat(64) })).toBe(exit);
    expect(next.store.addOwnerExit({ ...exit, withdrawTx: "d".repeat(64) })).toBe(exit);
    await next.store.save();
    expect(JSON.parse(await readFile(file, "utf-8"))).toMatchObject({ schema: 4, ownerExits: [exit] });

    const third = setup(rpc, chain, { file });
    expect(await third.store.load()).toMatch(/1 owners' exits; next ledger 1001$/);
    expect(third.store.ownerExits).toEqual([exit]);
  });

  it("keeps only the newest events when a list is full, without losing the totals", async () => {
    const events = Array.from({ length: 6 }, (_, i) => swapEvent({ ledger: 400 + i, vault: V1, signal: SIG_A, leader: LEADER }));
    const rpc = fakeRpc({ events });
    const chain = snapshotChain({ [V1]: { owner: OWNER, leader: LEADER } });
    const store = newStore(undefined, { maxSwaps: 4 });
    const indexer = new Indexer(DEPLOYMENT, rpc, store, newSnapshot(chain), undefined, { log: () => {} });

    await catchUp(indexer);

    expect(store.swaps.map((s) => s.ledger)).toEqual([402, 403, 404, 405]);
    expect(store.swapsOf(LEADER)).toBe(6);

    const deposits = Array.from({ length: 5 }, (_, i) => transferEvent({ ledger: 400 + i, vault: V1, kind: "deposit", account: OWNER, amount: 10n }));
    const kept = newStore(undefined, { maxTransfers: 2 });
    await catchUp(new Indexer(DEPLOYMENT, fakeRpc({ events: deposits }), kept, newSnapshot(chain), undefined, { log: () => {} }));
    expect(kept.transfers.map((t) => t.ledger)).toEqual([403, 404]);
    expect(kept.netOf(V1)).toEqual({ [USDC]: "50" });
  });
});
