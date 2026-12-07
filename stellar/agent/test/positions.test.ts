import { describe, expect, it } from "vitest";

import type { StoredSwap, StoredTransfer } from "../src/index-store.js";
import { buildPositions, fixedDown, fixedRound, type PositionInputs } from "../src/positions.js";
import type { VaultEntry } from "../src/vault-snapshot.js";
import { contractId, LEADER, OTHER_LEADER, USDC, XLM } from "./fakes.js";
import { at, eventId } from "./index-fakes.js";

const [VA, VB] = [contractId(21), contractId(22)];
/** 7-decimal tokens: one whole unit. */
const U = 10_000_000n;
const OWNER = "GBEFRRTN7A5C47S243CK4FHBHOXNNMZECPBGJABMEOSFHSIPWPXDYE3H";
const SIG = (n: number) => n.toString(16).padStart(2, "0").repeat(32);

let ledger = 100;
const next = () => (ledger += 10);

/** A buy: `spend` USDC base units for `get` XLM base units (null: fill unknown, `min` the floor). */
function buy(vault: string, seq: number, spend: bigint, get: bigint | null, o: { min?: bigint; leader?: string } = {}): StoredSwap {
  const l = next();
  return {
    id: eventId(l),
    vault,
    signal: SIG(seq),
    leader: o.leader ?? LEADER,
    pool: contractId(90),
    tokenIn: USDC,
    tokenOut: XLM,
    amountIn: spend.toString(),
    minOut: (o.min ?? get ?? 1n).toString(),
    amountOut: get === null ? null : get.toString(),
    usdValue: spend.toString(),
    ledger: l,
    at: at(l),
    tx: `buy-${l}`,
  };
}

/** A sell of `amount` XLM for `get` USDC; `usd` is the vault's USD value of the XLM sold. */
function sell(vault: string, seq: number, amount: bigint, get: bigint | null, usd = get ?? 1n, leader = LEADER): StoredSwap {
  const l = next();
  return {
    id: eventId(l),
    vault,
    signal: SIG(seq),
    leader,
    pool: contractId(90),
    tokenIn: XLM,
    tokenOut: USDC,
    amountIn: amount.toString(),
    minOut: "1",
    amountOut: get === null ? null : get.toString(),
    usdValue: usd.toString(),
    ledger: l,
    at: at(l),
    tx: `sell-${l}`,
  };
}

function transfer(vault: string, kind: "deposit" | "withdraw", token: string, amount: bigint): StoredTransfer {
  const l = next();
  return { id: eventId(l), vault, kind, token, account: OWNER, amount: amount.toString(), ledger: l, at: at(l), tx: `${kind}-${l}` };
}

/** Reflector-style prices: 14 decimals; XLM $0.25 unless given. */
function inputs(events: (StoredSwap | StoredTransfer)[], o: Partial<PositionInputs> & { xlm?: bigint; balances?: Record<string, bigint>; snapAt?: number | null } = {}): PositionInputs {
  const entries = new Map<string, VaultEntry>();
  for (const v of [VA, VB]) {
    entries.set(v, { vault: v, owner: OWNER, leader: LEADER, fundingAsset: USDC, balances: { [USDC]: 0n, [XLM]: o.balances?.[v] ?? 0n }, usd: 0n, unpriced: [] });
  }
  return {
    swaps: events.filter((e): e is StoredSwap => "tokenIn" in e),
    transfers: events.filter((e): e is StoredTransfer => "kind" in e),
    seqOf: (signal) => parseInt(signal.slice(0, 2), 16),
    fillOf: (s) => s.amountOut,
    snapshot: {
      at: o.snapAt === undefined ? Date.parse(at(1_000_000)) : o.snapAt,
      entries,
      prices: new Map([
        [USDC, { price: 10n ** 14n, oracleDecimals: 14, decimals: 7 }],
        [XLM, { price: o.xlm ?? 25n * 10n ** 12n, oracleDecimals: 14, decimals: 7 }],
      ]),
      tokens: new Map([
        [USDC, { decimals: 7 }],
        [XLM, { decimals: 7 }],
      ]),
    },
    covered: () => true,
    ...o,
  };
}

const vaultPositions = (o: PositionInputs, vault = VA) => buildPositions(o).byVault.get(vault) ?? [];

describe("fixed-point formatting", () => {
  it("truncates prices and rounds percentages half away from zero", () => {
    expect(fixedDown(1n, 3n, 7)).toBe("0.3333333");
    expect(fixedDown(2n, 3n, 7)).toBe("0.6666666");
    expect(fixedDown(5n, 1n, 7)).toBe("5.0000000");
    expect(fixedRound(-19895n, 10_000n, 2)).toBe("-1.99");
    expect(fixedRound(5n, 1000n, 2)).toBe("0.01");
    expect(fixedRound(-5n, 1000n, 2)).toBe("-0.01");
    expect(fixedRound(-4n, 1000n, 2)).toBe("0.00");
    expect(fixedRound(0n, 7n, 2)).toBe("0.00");
  });
});

describe("vault positions", () => {
  it("opens with a buy and closes with a sell of everything: realized result on spent vs received", () => {
    // 100 USDC for 400 XLM ($0.25), then 400 XLM for 110 USDC ($0.275).
    const [p, ...rest] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 400n * U, 110n * U)]));
    expect(rest).toEqual([]);
    expect(p).toMatchObject({
      vault: VA,
      leader: LEADER,
      asset: XLM,
      fundingAsset: USDC,
      state: "closed",
      closedBy: "signal",
      complete: true,
      priced: true,
      spent: (100n * U).toString(),
      bought: (400n * U).toString(),
      sold: (400n * U).toString(),
      received: (110n * U).toString(),
      avgEntryPrice: "0.2500000",
      avgExitPrice: "0.2750000",
      resultPct: "10.00",
      holding: "0",
      currentValue: null,
    });
    expect(p!.entries).toEqual([{ signalSeq: 1, tx: expect.any(String), at: p!.openedAt, spent: (100n * U).toString(), bought: (400n * U).toString(), exact: true }]);
    expect(p!.exits).toEqual([{ via: "signal", signalSeq: 2, tx: expect.any(String), at: p!.closedAt, sold: (400n * U).toString(), received: (110n * U).toString(), exact: true }]);
    // No fee table: the pool's fee is unknown.
    expect(p!.poolFeeBps).toBeNull();
  });

  it("carries the pool fee of the position's swaps from the deployment's venues", () => {
    const fees = (pool: string) => (pool === contractId(90) ? 100 : pool === contractId(91) ? 30 : null);
    const events = [buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 400n * U, 110n * U)];
    const book = buildPositions(inputs(events, { feeBpsOf: fees }));
    expect(book.byVault.get(VA)![0]!.poolFeeBps).toBe(100);
    expect(book.byLeader.get(LEADER)![0]!.poolFeeBps).toBe(100);
    // Swaps through pools with different fees, or a pool the deployment does not list: unknown.
    const other = { ...sell(VA, 2, 400n * U, 110n * U), pool: contractId(91) };
    expect(buildPositions(inputs([events[0]!, other], { feeBpsOf: fees })).byVault.get(VA)![0]!.poolFeeBps).toBeNull();
    const unlisted = { ...sell(VA, 2, 400n * U, 110n * U), pool: contractId(92) };
    expect(buildPositions(inputs([events[0]!, unlisted], { feeBpsOf: fees })).byVault.get(VA)![0]!.poolFeeBps).toBeNull();
  });

  it("matches the live Testnet vault: two entries, one full close, -1.99%", () => {
    const [p] = vaultPositions(inputs([buy(VA, 1, 20_000_000n, 167_238_216n), buy(VA, 2, 18_000_000n, 150_454_739n), sell(VA, 3, 317_692_955n, 37_244_002n, 37_568_817n)]));
    expect(p).toMatchObject({ state: "closed", spent: "38000000", bought: "317692955", sold: "317692955", received: "37244002", resultPct: "-1.99" });
    expect(p!.entries).toHaveLength(2);
    expect(p!.avgEntryPrice).toBe("0.1196123");
    expect(p!.avgExitPrice).toBe("0.1172326");
  });

  it("averages several entries, weighted by what each bought", () => {
    // 100 USDC at $0.25 (400 XLM) and 100 USDC at $0.20 (500 XLM): 200 USDC for 900 XLM.
    const [p] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), buy(VA, 2, 100n * U, 500n * U)]));
    expect(p).toMatchObject({ state: "open", spent: (200n * U).toString(), bought: (900n * U).toString(), avgEntryPrice: "0.2222222", avgExitPrice: null });
    // Open: holding from the snapshot, valued at the oracle (XLM $0.25 / USDC $1).
    const [q] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), buy(VA, 2, 100n * U, 500n * U)], { balances: { [VA]: 900n * U } }));
    expect(q).toMatchObject({ holding: (900n * U).toString(), currentPrice: "0.2500000", currentValue: (225n * U).toString(), resultPct: "12.50" });
  });

  it("keeps a partly closed position open, with the realized result of what was sold", () => {
    const events = [buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 200n * U, 60n * U)];
    const [p] = vaultPositions(inputs(events, { balances: { [VA]: 200n * U } }));
    expect(p).toMatchObject({ state: "open", sold: (200n * U).toString(), received: (60n * U).toString(), avgExitPrice: "0.3000000", realizedPct: "20.00", holding: (200n * U).toString() });
    expect(p!.exits).toHaveLength(1);
    // The rest is sold later: one position, closed, with both exits.
    const [q, ...rest] = vaultPositions(inputs([...events, sell(VA, 3, 200n * U, 40n * U)]));
    expect(rest).toEqual([]);
    expect(q).toMatchObject({ state: "closed", received: (100n * U).toString(), avgExitPrice: "0.2500000", resultPct: "0.00" });
    expect(q!.exits.map((e) => e.signalSeq)).toEqual([2, 3]);
  });

  it("closes when the remainder is dust: worth under $1 at the sell's own rate", () => {
    // Sells 399 of 400 XLM at $0.25: 1 XLM ($0.25) is left, under $1: closed.
    const [p] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 399n * U, 99n * U, 9_975n * 10n ** 4n * 10n)]));
    expect(p).toMatchObject({ state: "closed", closedBy: "signal", holding: (1n * U).toString() });
    // 10 XLM ($2.50) left is not dust: still open.
    const [q] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 390n * U, 97n * U, 975n * 10n ** 6n)]));
    expect(q).toMatchObject({ state: "open" });
    // A dollar threshold set higher (as POSITION_DUST_USD may be) closes it.
    const [r] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 390n * U, 97n * U, 975n * 10n ** 6n)], { dustUsd: 3n * U }));
    expect(r).toMatchObject({ state: "closed" });
    // A buy right after a close opens a new position.
    const all = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 399n * U, 99n * U, 9_975n * 10n ** 5n), buy(VA, 3, 10n * U, 40n * U)]));
    expect(all.map((x) => x.state)).toEqual(["closed", "open"]);
    expect(all[1]!.entries.map((e) => e.signalSeq)).toEqual([3]);
  });

  it("closes by withdrawal when the owner takes the asset out unsold: no realized result", () => {
    const [p] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), transfer(VA, "withdraw", XLM, 400n * U)]));
    expect(p).toMatchObject({ state: "closed", closedBy: "withdrawal", withdrawn: (400n * U).toString(), resultPct: null, avgExitPrice: null, avgEntryPrice: "0.2500000" });
    // A partial withdrawal leaves it open.
    const [q] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), transfer(VA, "withdraw", XLM, 100n * U)]));
    expect(q).toMatchObject({ state: "open", withdrawn: (100n * U).toString() });
    // Deposits and withdrawals of the funding asset are not positions.
    expect(vaultPositions(inputs([transfer(VA, "deposit", USDC, 100n * U), transfer(VA, "withdraw", USDC, 100n * U)]))).toEqual([]);
  });

  it("marks a position that began before the indexed history: a sell with no holding indexed", () => {
    const [p] = vaultPositions(inputs([sell(VA, 5, 400n * U, 100n * U)]));
    expect(p).toMatchObject({ state: "closed", complete: false, openedAt: null, entries: [], avgEntryPrice: null, resultPct: null, avgExitPrice: "0.2500000" });
    // A vault the history does not cover from its creation: its first position per asset is incomplete.
    const both = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 400n * U, 100n * U), buy(VA, 3, 10n * U, 40n * U)], { covered: () => false }));
    expect(both.map((x) => x.complete)).toEqual([false, true]);
    // A sell of more than was indexed marks it too.
    const [q] = vaultPositions(inputs([buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 500n * U, 125n * U)]));
    expect(q).toMatchObject({ state: "closed", complete: false });
  });

  it("counts deposits of the asset: before the first buy and while open", () => {
    const [p] = vaultPositions(inputs([transfer(VA, "deposit", XLM, 100n * U), buy(VA, 1, 100n * U, 400n * U), transfer(VA, "deposit", XLM, 50n * U), sell(VA, 2, 550n * U, 137n * U, 1375n * 10n ** 6n)]));
    expect(p).toMatchObject({ state: "closed", deposited: (150n * U).toString(), bought: (400n * U).toString(), sold: (550n * U).toString() });
    // A sell of deposited asset alone is a position with no entries, complete: its origin is indexed.
    const [q] = vaultPositions(inputs([transfer(VA, "deposit", XLM, 100n * U), sell(VA, 2, 100n * U, 25n * U)]));
    expect(q).toMatchObject({ state: "closed", complete: true, entries: [], deposited: (100n * U).toString(), resultPct: null });
  });

  it("never prices an unknown fill: it counts its floor in the holding only", () => {
    const [p] = vaultPositions(inputs([buy(VA, 1, 100n * U, null, { min: 390n * U }), buy(VA, 2, 100n * U, 400n * U)], { snapAt: null }));
    expect(p).toMatchObject({ state: "open", priced: false, spent: (100n * U).toString(), bought: (400n * U).toString(), holding: (790n * U).toString() });
    expect(p!.entries[0]).toMatchObject({ exact: false, bought: (390n * U).toString() });
  });

  it("keeps a position open on a stale snapshot zero: closing is decided by events only", () => {
    const events = [buy(VA, 1, 100n * U, 400n * U)];
    // The snapshot was read before the buy and shows 0.
    const [p] = vaultPositions(inputs(events, { snapAt: Date.parse(at(1)), balances: { [VA]: 0n } }));
    expect(p).toMatchObject({ state: "open", holding: (400n * U).toString() });
  });
});

describe("owners' exits (withdraw, then sell from the wallet)", () => {
  /** The owner's verified sale of what `w` withdrew: `sold` of it for `received` USDC. */
  const saleOf = (w: StoredTransfer, sold: bigint, received: bigint, vault = VA) => ({
    vault,
    asset: w.token,
    pool: contractId(90),
    withdrawTx: w.tx,
    saleTx: `sale-of-${w.tx}`,
    saleAt: at(w.ledger + 1),
    sold: sold.toString(),
    received: received.toString(),
  });

  it("ends the position as an owner exit with the wallet sale as its last exit and a realized result", () => {
    const b = buy(VA, 1, 100n * U, 400n * U);
    const w = transfer(VA, "withdraw", XLM, 400n * U);
    const book = buildPositions(inputs([b, w], { walletExits: [saleOf(w, 400n * U, 99n * U)], feeBpsOf: () => 100 }));
    const [p] = book.byVault.get(VA)!;
    expect(p).toMatchObject({
      state: "closed",
      closedBy: "owner_exit",
      closedAt: at(w.ledger + 1),
      withdrawn: (400n * U).toString(),
      sold: (400n * U).toString(),
      received: (99n * U).toString(),
      avgExitPrice: "0.2475000",
      resultPct: "-1.00",
      poolFeeBps: 100,
    });
    expect(p!.exits).toEqual([{ via: "wallet", signalSeq: null, tx: `sale-of-${w.tx}`, withdrawTx: w.tx, at: at(w.ledger + 1), sold: (400n * U).toString(), received: (99n * U).toString(), exact: true }]);
    expect(book.withdrawals.get(w.tx)).toBe(p!.id);
    // The same withdrawal without a reported sale: the asset was kept.
    const [kept] = vaultPositions(inputs([b, w]));
    expect(kept).toMatchObject({ closedBy: "withdrawal", resultPct: null, sold: "0" });
    expect(kept!.exits).toEqual([]);
  });

  it("keeps a wallet sale of part of a withdrawal: it realizes only what was sold", () => {
    const b = buy(VA, 1, 100n * U, 400n * U);
    const w = transfer(VA, "withdraw", XLM, 400n * U);
    const [p] = vaultPositions(inputs([b, w], { walletExits: [saleOf(w, 200n * U, 55n * U)] }));
    expect(p).toMatchObject({ closedBy: "owner_exit", sold: (200n * U).toString(), received: (55n * U).toString(), resultPct: "10.00" });
  });

  it("adds a wallet exit to a position a partial withdrawal leaves open", () => {
    const b = buy(VA, 1, 100n * U, 400n * U);
    const w = transfer(VA, "withdraw", XLM, 100n * U);
    const [p] = vaultPositions(inputs([b, w], { walletExits: [saleOf(w, 100n * U, 30n * U)], balances: { [VA]: 300n * U } }));
    expect(p).toMatchObject({ state: "open", sold: (100n * U).toString(), received: (30n * U).toString(), realizedPct: "20.00" });
    expect(p!.exits.map((e) => e.via)).toEqual(["wallet"]);
  });

  it("ignores a reported sale whose withdrawal is of another vault or asset", () => {
    const b = buy(VA, 1, 100n * U, 400n * U);
    const w = transfer(VA, "withdraw", XLM, 400n * U);
    const [p] = vaultPositions(inputs([b, w], { walletExits: [saleOf(w, 400n * U, 99n * U, VB)] }));
    expect(p).toMatchObject({ closedBy: "withdrawal" });
  });

  it("leaves owners' exits out of the leader's results and counts them apart", () => {
    // Both vaults buy 400 XLM for 100 USDC. VA's owner exits from the wallet at 99; VB sells by signal at 120.
    const a1 = buy(VA, 1, 100n * U, 400n * U);
    const b1 = buy(VB, 1, 100n * U, 400n * U);
    const wa = transfer(VA, "withdraw", XLM, 400n * U);
    const exits = [saleOf(wa, 400n * U, 99n * U)];
    const open = buildPositions(inputs([a1, b1, wa], { walletExits: exits, balances: { [VB]: 400n * U } }));
    const [lp] = open.byLeader.get(LEADER)!;
    expect(lp).toMatchObject({ state: "open", vaults: 2, vaultsOpen: 1, exitedByOwner: 1, exitedByWithdrawal: 0, sold: "0", received: "0", exits: [] });
    expect(lp).not.toHaveProperty("realizedPct");
    expect(lp).not.toHaveProperty("endedBy");
    // The owner-exited vault belongs to an open leader position.
    expect(open.openMembers.has(open.byVault.get(VA)![0]!.id)).toBe(true);

    const b2 = sell(VB, 2, 400n * U, 120n * U);
    const done = buildPositions(inputs([a1, b1, wa, b2], { walletExits: exits }));
    const [closed] = done.byLeader.get(LEADER)!;
    expect(closed).toMatchObject({ state: "closed", endedBy: "signal", exitedByOwner: 1, sold: (400n * U).toString(), received: (120n * U).toString(), resultPct: "20.00" });
    expect(closed!.exits.map((e) => [e.signalSeq, e.vaults])).toEqual([[2, 1]]);
    expect(done.openMembers.size).toBe(0);

    // Every vault left on its owner's own: the leader's signals realized nothing.
    const wb = transfer(VB, "withdraw", XLM, 400n * U);
    const none = buildPositions(inputs([a1, b1, wa, wb], { walletExits: exits }));
    expect(none.byLeader.get(LEADER)![0]).toMatchObject({ state: "closed", endedBy: "followers", exitedByOwner: 1, exitedByWithdrawal: 1, resultPct: null });
  });

  it("says a leader position ended by signal when a signal's sell closed any vault, even after a vault re-entered", () => {
    // VA withdraws, buys again on a later entry while VB is still in, and withdraws again; VB sells by signal.
    const a1 = buy(VA, 1, 100n * U, 400n * U);
    const b1 = buy(VB, 1, 100n * U, 400n * U);
    const wa1 = transfer(VA, "withdraw", XLM, 400n * U);
    const a2 = buy(VA, 2, 100n * U, 400n * U);
    const wa2 = transfer(VA, "withdraw", XLM, 400n * U);
    const b3 = sell(VB, 3, 400n * U, 110n * U);
    const book = buildPositions(inputs([a1, b1, wa1, a2, wa2, b3]));
    const lps = book.byLeader.get(LEADER)!;
    expect(lps).toHaveLength(1);
    // Two of VA's positions left by withdrawal: as many as the leader position has vaults.
    expect(lps[0]).toMatchObject({ state: "closed", vaults: 2, exitedByWithdrawal: 2, endedBy: "signal", sold: (400n * U).toString(), received: (110n * U).toString() });
    expect(lps[0]!.resultPct).not.toBeNull();
  });
});

describe("leader positions", () => {
  it("groups the vaults' positions: open while any is open, closed when all are, with per-signal legs", () => {
    const a1 = buy(VA, 1, 100n * U, 400n * U);
    const b2 = buy(VB, 2, 50n * U, 200n * U);
    const a3 = sell(VA, 3, 400n * U, 120n * U);
    const b4 = sell(VB, 4, 200n * U, 60n * U);
    const first = buildPositions(inputs([a1, b2, a3], { balances: { [VB]: 200n * U } }));
    const [open] = first.byLeader.get(LEADER)!;
    expect(open).toMatchObject({ state: "open", vaults: 2, vaultsOpen: 1, spent: (150n * U).toString(), bought: (600n * U).toString(), holding: (200n * U).toString() });
    expect(open!.entries.map((e) => [e.signalSeq, e.vaults, e.amountIn])).toEqual([
      [1, 1, (100n * U).toString()],
      [2, 1, (50n * U).toString()],
    ]);
    // Every swap of an open leader position is marked, the closed vault's included.
    expect([...first.openSwaps].sort()).toEqual([a1.id, b2.id, a3.id].sort());

    expect(open).not.toHaveProperty("endedBy");
    const done = buildPositions(inputs([a1, b2, a3, b4]));
    const [closed] = done.byLeader.get(LEADER)!;
    expect(closed).toMatchObject({ state: "closed", endedBy: "signal", vaults: 2, vaultsOpen: 0, received: (180n * U).toString(), resultPct: "20.00", closedAt: b4.at });
    expect(done.openSwaps.size).toBe(0);
  });

  it("starts a new leader position after the leader was flat, and keeps leaders and assets apart", () => {
    const events = [
      buy(VA, 1, 100n * U, 400n * U),
      sell(VA, 2, 400n * U, 100n * U),
      buy(VB, 3, 100n * U, 400n * U),
      buy(VA, 1, 10n * U, 40n * U, { leader: OTHER_LEADER }),
    ];
    // VA's second buy came after it closed: a new vault position, under the other leader.
    const book = buildPositions(inputs(events));
    expect(book.byLeader.get(LEADER)!.map((p) => [p.state, p.vaults])).toEqual([
      ["closed", 1],
      ["open", 1],
    ]);
    expect(book.byLeader.get(OTHER_LEADER)!.map((p) => [p.state, p.vaults])).toEqual([["open", 1]]);
    expect(new Set([...book.byLeader.values()].flat().map((p) => p.id)).size).toBe(3);
  });

  it("gives stable ids: the same history gives the same ids", () => {
    const events = [buy(VA, 1, 100n * U, 400n * U), sell(VA, 2, 400n * U, 100n * U)];
    const a = buildPositions(inputs(events));
    const b = buildPositions(inputs(events));
    expect(a.byVault.get(VA)![0]!.id).toBe(b.byVault.get(VA)![0]!.id);
    expect(a.byLeader.get(LEADER)![0]!.id).toBe(b.byLeader.get(LEADER)![0]!.id);
    expect(a.byVault.get(VA)![0]!.id).toMatch(/^[0-9a-f]{32}$/);
  });
});
