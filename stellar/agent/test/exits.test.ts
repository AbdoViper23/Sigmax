/**
 * Owners' exits, checked against two REAL Testnet transactions (fetched once with the RPC's
 * `getTransaction` and kept in `fixtures/owner-exit-testnet.json`): follower2's "Exit now" on vault
 * CA4V…YI64, a withdrawal of 5 XLM to the owner, then the owner's sale of those 5 XLM through the
 * vault's allowlisted Aquarius pool for 0.5856533 USDC. The worlds below give that vault an open XLM
 * trade (or none) so the same pair is accepted (or refused) as the relay would on the chain.
 */

import { readFileSync } from "node:fs";

import { TESTNET_PASSPHRASE } from "@sigmax/stellar-client";
import { Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { checkSale, ExitRecorder, type ExitPolicy, type RawTx } from "../src/exits.js";
import { createApi, RateLimiter } from "../src/http.js";
import { Indexer } from "../src/indexer.js";
import { ReadApi, type VaultPositions } from "../src/read-api.js";
import { Sessions } from "../src/session.js";
import { DEPLOYMENT, LEADER, POOL, USDC, XLM } from "./fakes.js";
import { fakeRpc, newSnapshot, newStore, signalEvent, snapshotChain, swapEvent, transferEvent, vaultEvent } from "./index-fakes.js";
import { signIn } from "./session-fakes.js";

const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/owner-exit-testnet.json", import.meta.url), "utf-8")) as Record<string, RawTx>;
const VAULT = "CA4V3EHSYANKQZ5X54WSHZVCTAATUHQPA2OIHLU4U3GGZG6ZJM7OYI64";
const OWNER = "GDZXIGLZRIHW5OEHHLYKKLLJ6XRFIHRMNSKEOFRUSWMBERXQRCFJYZYT";
const WITHDRAW = "024e543568936e54e89bb4f89e33985ebbaa363c1881ef2197b54909bb0172c9";
const SALE = "a9d22191c36794a7e367e374806a27ea4b6b5974ee6769a83249d1e584fae0ec";
const SIG = "5e".repeat(32);
const POLICY: ExitPolicy = { fundingAsset: USDC, venues: [{ pool: POOL, tokens: [USDC, XLM] }] };

/**
 * The real vault in an indexed world. `trade`: it bought 5 XLM for 0.6 USDC by a signal (an open
 * position), else the XLM was only deposited. `withdrawal`: the real withdrawal is indexed.
 */
async function world(o: { trade?: boolean; withdrawal?: boolean; policy?: ExitPolicy; txs?: Record<string, RawTx> } = {}) {
  const events = [
    vaultEvent({ ledger: 200, owner: OWNER, leader: LEADER, vault: VAULT, index: 0 }),
    ...(o.trade ?? true
      ? [
          signalEvent({ ledger: 300, leader: LEADER, commitment: SIG, seq: 1 }),
          swapEvent({ ledger: 301, vault: VAULT, signal: SIG, leader: LEADER, tokenIn: USDC, tokenOut: XLM, amountIn: 6_000_000n, minOut: 49_000_000n, usdValue: 6_000_000n, tx: "buy" }),
        ]
      : [transferEvent({ ledger: 301, vault: VAULT, kind: "deposit", token: XLM, account: OWNER, amount: 50_000_000n, tx: "deposit" })]),
  ];
  if (o.withdrawal ?? true) events.push(transferEvent({ ledger: 900, vault: VAULT, kind: "withdraw", token: XLM, account: OWNER, amount: 50_000_000n, tx: WITHDRAW }));
  const rpc = fakeRpc({ events });
  rpc.state.txs.set("buy", { status: "success", returnValue: nativeToScVal(50_000_000n, { type: "i128" }) });
  const chain = snapshotChain({ [VAULT]: { owner: OWNER, leader: LEADER, usdc: 10n, xlm: 0n } }, { [LEADER]: 1 });
  const store = newStore();
  const snapshot = newSnapshot(chain);
  const indexer = new Indexer(DEPLOYMENT, rpc, store, snapshot, undefined, { log: () => {} });
  const read = new ReadApi({ store, snapshot, indexer, feeBpsOf: (pool) => DEPLOYMENT.venues.find((v) => v.pool === pool)?.feeBps ?? null });
  while (await indexer.tick());
  await snapshot.refresh([LEADER]);
  const txs = o.txs ?? FIXTURE;
  const source = { rawTransaction: vi.fn(async (hash: string) => txs[hash] ?? { status: "NOT_FOUND" }) };
  const policyOf = vi.fn(async () => o.policy ?? POLICY);
  const save = vi.spyOn(store, "save");
  const exits = new ExitRecorder({ store, read, txs: source, policyOf, networkPassphrase: TESTNET_PASSPHRASE, now: () => Date.parse("2026-12-07T05:00:00Z") });
  return { rpc, store, read, indexer, exits, source, policyOf, save };
}

const body = { withdrawTx: WITHDRAW, saleTx: SALE };

describe("owners' exits: the real Testnet withdrawal and sale", () => {
  it("accepts the pair for an open trade: the position ends as an owner exit with the sale's amounts", async () => {
    const w = await world();
    const res = await w.exits.record(VAULT, OWNER, body);
    expect(res.status).toBe(201);
    const out = res.body as { exit: Record<string, unknown>; position: VaultPositions["positions"][number]; pending: boolean };
    expect(out.exit).toEqual({
      vault: VAULT,
      owner: OWNER,
      asset: XLM,
      fundingAsset: USDC,
      pool: POOL,
      withdrawTx: WITHDRAW,
      withdrawLedger: 6118428,
      withdrawAt: new Date(1796615789 * 1000).toISOString(),
      withdrawn: "50000000",
      saleTx: SALE,
      saleLedger: 6118429,
      saleAt: new Date(1796615794 * 1000).toISOString(),
      sold: "50000000",
      received: "5856533",
      recordedAt: "2026-12-07T05:00:00.000Z",
    });
    expect(out.pending).toBe(false);
    expect(out.position).toMatchObject({
      vault: VAULT,
      state: "closed",
      closedBy: "owner_exit",
      closedAt: new Date(1796615794 * 1000).toISOString(),
      spent: "6000000",
      bought: "50000000",
      sold: "50000000",
      received: "5856533",
      avgEntryPrice: "0.1200000",
      avgExitPrice: "0.1171306",
      resultPct: "-2.39",
      poolFeeBps: 100,
    });
    expect(out.position.exits).toEqual([
      { via: "wallet", signalSeq: null, tx: SALE, withdrawTx: WITHDRAW, at: new Date(1796615794 * 1000).toISOString(), sold: "50000000", received: "5856533", exact: true },
    ]);
    // Kept in the data file, written before the answer.
    expect(w.store.ownerExits).toHaveLength(1);
    expect(w.save).toHaveBeenCalled();
    // The leader's results leave it out and count it apart.
    expect(w.read.leaderPositions(LEADER, "closed").positions[0]).toMatchObject({ exitedByOwner: 1, exitedByWithdrawal: 0, sold: "0", resultPct: null });

    // Idempotent: the same pair again is the kept record, without reading the chain.
    w.source.rawTransaction.mockClear();
    const again = await w.exits.record(VAULT, OWNER, { withdrawTx: WITHDRAW.toUpperCase(), saleTx: SALE });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);
    expect(w.source.rawTransaction).not.toHaveBeenCalled();
    // Either hash with another transaction is refused.
    expect(await w.exits.record(VAULT, OWNER, { withdrawTx: WITHDRAW, saleTx: "ab".repeat(32) })).toMatchObject({ status: 409, body: { code: "already_recorded" } });
    expect(await w.exits.record(VAULT, OWNER, { withdrawTx: "ab".repeat(32), saleTx: SALE })).toMatchObject({ status: 409, body: { code: "already_recorded" } });
    expect(w.store.ownerExits).toHaveLength(1);
  });

  it("refuses the pair when the vault had no open trade in the asset (the live case: plain deposited XLM)", async () => {
    const w = await world({ trade: false });
    const res = await w.exits.record(VAULT, OWNER, body);
    expect(res).toMatchObject({ status: 422, body: { code: "no_open_position" } });
    expect(w.store.ownerExits).toHaveLength(0);
  });

  it("accepts the pair before the indexer read the withdrawal, and ends the position once it has", async () => {
    const w = await world({ withdrawal: false });
    const res = await w.exits.record(VAULT, OWNER, body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ pending: true, position: { state: "open" } });
    // The withdrawal is indexed (in a ledger after what the indexer had read): the kept exit ends the position.
    w.rpc.state.events.push(transferEvent({ ledger: 1_050, vault: VAULT, kind: "withdraw", token: XLM, account: OWNER, amount: 50_000_000n, tx: WITHDRAW }));
    w.rpc.state.latest = 1_100;
    while (await w.indexer.tick());
    const [p] = w.read.vaultPositions(VAULT, "closed", true).positions;
    expect(p).toMatchObject({ closedBy: "owner_exit", received: "5856533" });
    // Asked again: the kept record, now applied.
    expect(await w.exits.record(VAULT, OWNER, body)).toMatchObject({ status: 200, body: { pending: false, position: { closedBy: "owner_exit" } } });
  });

  it("checks who asks, the request and the vault before reading the chain", async () => {
    const w = await world();
    expect(await w.exits.record(VAULT, null, body)).toMatchObject({ status: 401, body: { code: "no_session" } });
    expect(await w.exits.record(VAULT, Keypair.random().publicKey(), body)).toMatchObject({ status: 403, body: { code: "not_owner" } });
    expect(await w.exits.record(VAULT, LEADER, body)).toMatchObject({ status: 403, body: { code: "not_owner" } });
    expect(await w.exits.record(VAULT, OWNER, { withdrawTx: "nope", saleTx: SALE })).toMatchObject({ status: 400, body: { code: "bad_request" } });
    expect(await w.exits.record(VAULT, OWNER, { withdrawTx: SALE, saleTx: SALE })).toMatchObject({ status: 400, body: { code: "bad_request" } });
    expect(await w.exits.record(VAULT, OWNER, null)).toMatchObject({ status: 400, body: { code: "bad_request" } });
    expect(await w.exits.record("not-a-vault", OWNER, body)).toMatchObject({ status: 400 });
    expect(await w.exits.record(POOL, OWNER, body)).toMatchObject({ status: 404, body: { code: "not_a_vault" } });
    expect(w.source.rawTransaction).not.toHaveBeenCalled();
  });

  it("refuses transactions that are not this vault's withdrawal and the owner's sale of it", async () => {
    const w = await world();
    // The two swapped: the sale is not a withdrawal.
    expect(await w.exits.record(VAULT, OWNER, { withdrawTx: SALE, saleTx: WITHDRAW })).toMatchObject({ status: 422, body: { code: "not_a_withdrawal" } });
    // Not on the chain.
    expect(await w.exits.record(VAULT, OWNER, { withdrawTx: "cd".repeat(32), saleTx: SALE })).toMatchObject({ status: 422, body: { code: "withdraw_not_found" } });
    expect(await w.exits.record(VAULT, OWNER, { withdrawTx: WITHDRAW, saleTx: "cd".repeat(32) })).toMatchObject({ status: 422, body: { code: "sale_not_found" } });
    expect(w.store.ownerExits).toHaveLength(0);
  });

  it("refuses a sale outside the vault's allowlisted pool or pair", async () => {
    const other = await world({ policy: { fundingAsset: USDC, venues: [{ pool: DEPLOYMENT.contracts.signalRegistry, tokens: [USDC, XLM] }] } });
    expect(await other.exits.record(VAULT, OWNER, body)).toMatchObject({ status: 422, body: { code: "pool_not_allowlisted" } });
    const flipped = await world({ policy: { fundingAsset: USDC, venues: [{ pool: POOL, tokens: [XLM, USDC] }] } });
    expect(await flipped.exits.record(VAULT, OWNER, body)).toMatchObject({ status: 422, body: { code: "wrong_pair" } });
  });

  it("refuses a failed transaction, a sale before the withdrawal or more than an hour after it", async () => {
    const tamper = (hash: string, patch: Partial<RawTx>) => ({ ...FIXTURE, [hash]: { ...FIXTURE[hash]!, ...patch } });
    const cases: [Record<string, RawTx>, string][] = [
      [tamper(WITHDRAW, { status: "FAILED" }), "withdraw_failed"],
      [tamper(SALE, { status: "FAILED" }), "sale_failed"],
      [tamper(SALE, { ledger: 6118428, applicationOrder: 3 }), "sale_before_withdrawal"],
      [tamper(SALE, { ledger: 6118400 }), "sale_before_withdrawal"],
      [tamper(SALE, { createdAt: String(1796615789 + 3_601) }), "sale_too_late"],
      // Events of another transaction: the amounts no longer agree.
      [tamper(SALE, { events: FIXTURE[WITHDRAW]!.events }), "sale_unreadable"],
    ];
    for (const [txs, code] of cases) {
      const w = await world({ txs });
      expect(await w.exits.record(VAULT, OWNER, body), code).toMatchObject({ status: 422, body: { code } });
    }
    // An hour exactly is still in time.
    const w = await world({ txs: tamper(SALE, { createdAt: String(1796615789 + 3_600) }) });
    expect((await w.exits.record(VAULT, OWNER, body)).status).toBe(201);
  });

  it("refuses a sale of more than the withdrawal took out", () => {
    const withdrawal = { token: XLM, amount: 49_999_999n, ledger: 6118428, order: 8, createdAt: 1796615789 };
    expect(() => checkSale(FIXTURE[SALE]!, OWNER, withdrawal, USDC, POLICY, TESTNET_PASSPHRASE)).toThrow(/more of the asset/);
    expect(checkSale(FIXTURE[SALE]!, OWNER, { ...withdrawal, amount: 50_000_000n }, USDC, POLICY, TESTNET_PASSPHRASE)).toMatchObject({ sold: 50_000_000n, received: 5_856_533n });
    expect(() => checkSale(FIXTURE[SALE]!, LEADER, { ...withdrawal, amount: 50_000_000n }, USDC, POLICY, TESTNET_PASSPHRASE)).toThrow(/not made by the vault's owner/);
  });

  it("answers 502 when the chain cannot be read, and keeps nothing", async () => {
    const w = await world();
    w.source.rawTransaction.mockRejectedValue(new Error("rpc down"));
    expect(await w.exits.record(VAULT, OWNER, body)).toMatchObject({ status: 502, body: { code: "chain_unavailable" } });
    const p = await world();
    p.policyOf.mockRejectedValue(new Error("rpc down"));
    expect(await p.exits.record(VAULT, OWNER, body)).toMatchObject({ status: 502, body: { code: "chain_unavailable" } });
    expect(p.store.ownerExits).toHaveLength(0);
  });
});

describe("POST /vaults/:vault/exits", () => {
  async function serve() {
    const w = await world();
    const sessions = new Sessions({ webOrigin: "http://web", relayOrigin: "http://relay", network: "testnet" });
    const api = createApi({
      relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
      health: async () => ({ ok: true }),
      corsOrigins: [],
      rateLimit: new RateLimiter(30),
      read: w.read,
      sessions,
      exits: w.exits,
      exitRateLimit: new RateLimiter(5),
    });
    const call = (o: { method?: string; token?: string; contentType?: string; json?: unknown } = {}) =>
      api({
        method: o.method ?? "POST",
        url: `/vaults/${VAULT}/exits`,
        ip: "203.0.113.9",
        contentType: o.contentType ?? "application/json",
        authorization: o.token === undefined ? undefined : `Bearer ${o.token}`,
        body: async () => JSON.stringify(o.json ?? body),
      });
    return { w, sessions, call };
  }

  it("needs a session of the vault's owner, JSON and POST, and is rate-limited", async () => {
    const { w, sessions, call } = await serve();
    const none = await call();
    expect(none).toMatchObject({ status: 401, body: { code: "no_session" } });
    expect(none.headers["cache-control"]).toBe("no-store");
    const stranger = await signIn(sessions, Keypair.random());
    expect(await call({ token: stranger })).toMatchObject({ status: 403, body: { code: "not_owner" } });
    expect((await call({ token: stranger, contentType: "text/plain" })).status).toBe(415);
    expect((await call({ method: "GET", token: stranger })).status).toBe(405);
    // Five a minute per address: two more, then 429.
    expect((await call({ token: stranger })).status).toBe(403);
    expect((await call({ token: stranger })).status).toBe(403);
    expect((await call({ token: stranger })).status).toBe(429);
    expect(w.source.rawTransaction).not.toHaveBeenCalled();
  });
});
