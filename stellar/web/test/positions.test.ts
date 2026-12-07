import { afterEach, describe, expect, it, vi } from "vitest";

import { deployment, deploymentAssets } from "@/lib/deployment";
import {
  endedByFollowersLine,
  leaderEndedBy,
  splitFinished,
  fetchLeaderPositions,
  fetchVaultPositions,
  finishedHeading,
  formatChangePct,
  formatPositionPrice,
  heldFor,
  openItems,
  openTradeCount,
  parsePositions,
  pctTone,
  poolFeeText,
  positionAmount,
  positionNotes,
  priceLine,
  resultOf,
  resultSeries,
  sharedFeeText,
  signalName,
  tradeSpan,
  valueAt,
  type LeaderPosition,
  type VaultPosition,
} from "@/lib/positions";
import { RelayError } from "@/lib/relay";

const USDC = deployment.assets.USDC!.token;
const XLM = deployment.assets.XLM!.token;
const VAULT = "CA4V3EHSYANKQZ5X54WSHZVCTAATUHQPA2OIHLU4U3GGZG6ZJM7OYI64";
const LEADER = "GAWDI7743MHYYHXL3NXTQWQ76WZJOLQZXPC7DU4MORMRZT6TMK75JV4P";

/** A finished vault position as the relay served it on Testnet (signals 39 and 40). */
function closedVault(over: Partial<VaultPosition> = {}): VaultPosition {
  return {
    id: "6425869da722def3cd751b94c017b47f",
    vault: VAULT,
    leader: LEADER,
    asset: XLM,
    fundingAsset: USDC,
    assetDecimals: 7,
    fundingDecimals: 7,
    state: "closed",
    openedAt: "2026-12-07T02:41:49Z",
    closedAt: "2026-12-07T02:42:04Z",
    complete: true,
    priced: true,
    entries: [{ signalSeq: 39, tx: "2c2d".padEnd(64, "0"), at: "2026-12-07T02:41:49Z", spent: "19924400", bought: "166604866", exact: true }],
    exits: [{ signalSeq: 40, tx: "d80d".padEnd(64, "0"), at: "2026-12-07T02:42:04Z", sold: "166604866", received: "19527965", exact: true }],
    deposited: "0",
    withdrawn: "0",
    spent: "19924400",
    bought: "166604866",
    sold: "166604866",
    received: "19527965",
    avgEntryPrice: "0.1195907",
    avgExitPrice: "0.1172112",
    holding: "0",
    currentPrice: "0.1195608",
    currentValue: null,
    resultPct: "-1.99",
    closedBy: "signal",
    ...over,
  };
}

const openVault = (over: Partial<VaultPosition> = {}): VaultPosition =>
  closedVault({ id: "open1", state: "open", closedAt: undefined, closedBy: undefined, exits: [], sold: "0", received: "0", avgExitPrice: null, holding: "166604866", currentValue: "19919700", resultPct: "0.25", ...over });

function leaderPos(over: Partial<LeaderPosition> = {}): LeaderPosition {
  const v = closedVault();
  return {
    id: "e1ea",
    leader: LEADER,
    asset: XLM,
    fundingAsset: USDC,
    assetDecimals: 7,
    fundingDecimals: 7,
    state: "closed",
    openedAt: v.openedAt,
    closedAt: v.closedAt,
    complete: true,
    priced: true,
    vaults: 3,
    vaultsOpen: 0,
    exitedByWithdrawal: 0,
    entries: [{ signalSeq: 39, at: v.openedAt!, vaults: 3, amountIn: "59773200", amountOut: "499814598" }],
    exits: [{ signalSeq: 40, at: v.closedAt!, vaults: 3, amountIn: "499814598", amountOut: "58583895" }],
    spent: "59773200",
    bought: "499814598",
    sold: "499814598",
    received: "58583895",
    avgEntryPrice: "0.1195907",
    avgExitPrice: "0.1172112",
    holding: "0",
    currentPrice: "0.1195608",
    currentValue: null,
    resultPct: "-1.99",
    ...over,
  };
}

describe("formatters", () => {
  it("prices: 4 decimals with units, null when not known", () => {
    expect(formatPositionPrice("0.1195907")).toBe("0.1196");
    expect(formatPositionPrice(null)).toBeNull();
    expect(formatPositionPrice("not a number")).toBeNull();
    expect(priceLine("0.1172112", closedVault())).toBe("0.1172 USDC per XLM");
    expect(priceLine(null, closedVault())).toBeNull();
  });

  it("change and result percentages are signed, with a tone", () => {
    expect(formatChangePct("-1.99")).toBe("-1.99%");
    expect(formatChangePct("12.5")).toBe("+12.50%");
    expect(formatChangePct("0.00")).toBe("0.00%");
    expect(formatChangePct(null)).toBeNull();
    expect(pctTone("-1.99")).toBe("loss");
    expect(pctTone("0.01")).toBe("gain");
    expect(pctTone("0")).toBe("flat");
    expect(pctTone(undefined)).toBeNull();
  });

  it("amounts follow the list rule, for any decimals", () => {
    expect(positionAmount("166604866", 7)).toBe("16.6604");
    expect(positionAmount("20000000", null)).toBe("2.00");
    expect(positionAmount(1234500n, 6)).toBe("1.2345");
    expect(positionAmount("100", 2)).toBe("1.00");
  });

  it("values a holding at a wire price, cut toward zero", () => {
    // 16.6604866 XLM at 0.1195608 USDC per XLM = 1.99194... USDC
    expect(valueAt(166604866n, "0.1195608", 7, 7)).toBe(19919411n);
    expect(valueAt(10_000_000n, "1", 7, 6)).toBe(1_000_000n);
    expect(valueAt(1n, null, 7, 7)).toBeNull();
    expect(valueAt(1n, "-1", 7, 7)).toBeNull();
  });

  it("names signals, counts and headings", () => {
    expect(signalName(6)).toBe("Signal 6");
    expect(signalName(null)).toBe("An earlier signal");
    expect(finishedHeading(0)).toBe("Finished trades");
    expect(finishedHeading(1)).toBe("1 finished trade");
    expect(finishedHeading(3)).toBe("3 finished trades");
    expect(finishedHeading(200)).toBe("Latest 200 finished trades");
  });

  it("says how long a trade was held", () => {
    expect(heldFor(closedVault())).toBe("15 seconds");
    expect(heldFor({ openedAt: "2026-12-06T22:53:54Z", closedAt: "2026-12-07T01:10:14Z" })).toBe("2 hours");
    expect(heldFor({ openedAt: null })).toBeNull();
    expect(heldFor({ openedAt: "2026-12-01T00:00:00Z" }, Date.parse("2026-12-04T01:00:00Z"))).toBe("3 days");
  });
});

describe("resultOf", () => {
  it("realized for a sell, unrealized while open", () => {
    expect(resultOf(closedVault())).toMatchObject({ kind: "realized", text: "-1.99%", tone: "loss" });
    expect(resultOf(openVault())).toMatchObject({ kind: "unrealized", text: "+0.25%", tone: "gain" });
  });

  it("a trade the owner withdrew has no result, and says so", () => {
    const r = resultOf(closedVault({ closedBy: "withdrawal", resultPct: null, avgExitPrice: null, exits: [] }));
    expect(r.kind).toBe("withdrawn");
    expect(r.text).toBe("Withdrawn, kept in the wallet");
    expect(r.text).not.toMatch(/not sold/);
    expect(r.note).toMatch(/owner withdrew/);
    expect(resultOf(leaderPos({ exitedByWithdrawal: 3, resultPct: null })).kind).toBe("withdrawn");
  });

  it("a trade the owner exited with Exit now is a sale from the wallet, with its realized result", () => {
    const p = closedVault({ closedBy: "owner_exit", resultPct: "-1.20" });
    expect(resultOf(p)).toMatchObject({ kind: "realized", text: "-1.20%", label: "Exited: sold from your wallet", tone: "loss" });
    // Never "not sold" after a sale, even when the relay could not price it.
    const unpriced = resultOf(closedVault({ closedBy: "owner_exit", resultPct: null }));
    expect(unpriced).toMatchObject({ kind: "unknown", label: "Exited: sold from your wallet" });
    expect(`${unpriced.text} ${unpriced.label}`).not.toMatch(/not sold/);
    expect(positionNotes(closedVault({ closedBy: "owner_exit", withdrawn: "50000000" }))).toEqual([]);
  });

  it("states the pool fee from the position when the relay reports it", () => {
    expect(poolFeeText({ poolFeeBps: 100 })).toBe("1%");
    expect(poolFeeText({})).toBeNull();
    expect(sharedFeeText([{ poolFeeBps: 100 }, { poolFeeBps: 100 }, {}])).toBe("1%");
    expect(sharedFeeText([{ poolFeeBps: 100 }, { poolFeeBps: 30 }])).toBeNull();
  });

  it("not known, with the reason", () => {
    expect(resultOf(openVault({ resultPct: null, currentPrice: null }))).toMatchObject({ kind: "unknown", text: "Not known", note: "The oracle has no current price for it." });
    expect(resultOf(closedVault({ resultPct: null })).note).toMatch(/entry or exit price/);
  });

  it("a leader result counts only the vaults that sold", () => {
    expect(resultOf(leaderPos({ exitedByWithdrawal: 1 })).note).toBe("Counts the vaults that sold on the leader's signal; 1 follower left on their own and is not counted.");
    expect(resultOf(leaderPos({ exitedByWithdrawal: 0, exitedByOwner: 2 })).note).toMatch(/2 followers left on their own and are not counted/);
  });
});

describe("positionNotes", () => {
  it("says nothing for a complete, priced trade", () => {
    expect(positionNotes(closedVault())).toEqual([]);
  });
  it("is honest about missing history, fills and owner moves", () => {
    const notes = positionNotes(openVault({ complete: false, openedAt: null, priced: false, deposited: "50000000", withdrawn: "10000000" }));
    expect(notes[0]).toMatch(/began before Sigmax's history/);
    expect(notes[1]).toMatch(/Some fills are not known/);
    expect(notes[2]).toBe("Includes 5.00 XLM the owner deposited; prices count only what trades bought.");
    expect(notes[3]).toBe("The owner withdrew 1.00 XLM of it.");
    expect(positionNotes(closedVault({ complete: false }))[0]).toMatch(/^It may have begun/);
  });
});

describe("openItems", () => {
  const assets = deploymentAssets();
  it("lists relay positions with the on-chain holding, then holdings no trade explains", () => {
    const items = openItems([openVault()], { [USDC]: 5n, [XLM]: 7n }, assets, USDC);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ asset: XLM, symbol: "XLM", held: 7n });
    expect(items[0]!.position?.id).toBe("open1");
  });
  it("a deposited asset with no position is its own item; the funding asset never is", () => {
    const items = openItems([], { [USDC]: 50n, [XLM]: 5n }, assets, USDC);
    expect(items).toEqual([{ asset: XLM, symbol: "XLM", decimals: 7, held: 5n, position: null }]);
    expect(openItems([], { [USDC]: 50n, [XLM]: 0n }, assets, USDC)).toEqual([]);
    // A vault whose funding asset is unknown offers no plain holding as a trade.
    expect(openItems([], { [USDC]: 50n, [XLM]: 5n }, assets, undefined)).toEqual([]);
  });
  it("keeps an open position the chain shows as emptied (the relay catches up), and ignores closed ones", () => {
    const items = openItems([openVault(), closedVault()], { [XLM]: 0n }, assets, USDC);
    expect(items).toHaveLength(1);
    expect(items[0]!.held).toBe(0n);
    expect(openItems([openVault()], null, assets, USDC)[0]!.held).toBeNull();
  });
  it("counts open trades from positions only", () => {
    expect(openTradeCount([openVault(), closedVault()])).toBe(1);
    expect(openTradeCount(null)).toBe(0);
  });
});

describe("parsing and fetching", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts the relay's shape and refuses others", () => {
    expect(parsePositions({ vault: VAULT, state: "closed", positions: [closedVault()] })).toHaveLength(1);
    expect(parsePositions({ positions: [{ id: "x" }] })).toBeNull();
    expect(parsePositions([closedVault()])).toBeNull();
    expect(parsePositions(null)).toBeNull();
  });

  it("fetches a vault's positions; 404 is null; 503 is still indexing", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/vaults/C404")) return new Response(JSON.stringify({ error: "not a vault" }), { status: 404 });
      if (url.includes("/vaults/C503")) return new Response(JSON.stringify({ error: "indexing" }), { status: 503 });
      return new Response(JSON.stringify({ vault: VAULT, state: "open", positions: [openVault()] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchVaultPositions(VAULT, "open")).toHaveLength(1);
    expect(fetchMock.mock.calls[0]![0]).toMatch(new RegExp(`/vaults/${VAULT}/positions\\?state=open$`));
    expect(await fetchVaultPositions("C404", "closed")).toBeNull();
    await expect(fetchVaultPositions("C503", "closed")).rejects.toMatchObject({ status: 503 });
  });

  it("sends the vault owner's session token for open vault positions", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      if (!auth) return new Response(JSON.stringify({ error: "owner only" }), { status: 401 });
      return new Response(JSON.stringify({ vault: VAULT, state: "open", positions: [openVault()] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchVaultPositions(VAULT, "open")).rejects.toMatchObject({ status: 401 });
    expect(await fetchVaultPositions(VAULT, "open", { token: "own3r" })).toHaveLength(1);
    expect((fetchMock.mock.calls[1]![1]!.headers as Record<string, string>).authorization).toBe("Bearer own3r");
  });

  it("sends the leader's session token for open positions, and keeps holdings", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      if (!auth) return new Response(JSON.stringify({ error: "sign in" }), { status: 401 });
      return new Response(JSON.stringify({ leader: LEADER, state: "open", positions: [leaderPos({ state: "open" })], holdings: { [XLM]: { vaults: 2 } } }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchLeaderPositions(LEADER, "open")).rejects.toBeInstanceOf(RelayError);
    const r = await fetchLeaderPositions(LEADER, "open", { token: "t0k" });
    expect((fetchMock.mock.calls[1]![1]!.headers as Record<string, string>).authorization).toBe("Bearer t0k");
    expect(r?.positions).toHaveLength(1);
    expect(r?.holdings?.[XLM]?.vaults).toBe(2);
  });
});

describe("tradeSpan", () => {
  it("gives times on one day and dates across days", () => {
    const one = tradeSpan("2026-12-07T04:41:00Z", "2026-12-07T04:42:00Z")!;
    expect(one.sameDay).toBe(true);
    expect(one.to).toMatch(/\d:\d\d (AM|PM)$/);
    expect(one.from).not.toMatch(/(AM|PM)$/);
    const two = tradeSpan("2026-12-01T12:00:00Z", "2026-12-05T12:00:00Z")!;
    expect(two.sameDay).toBe(false);
    expect(two.from).not.toBe(two.to);
    expect(tradeSpan(null, "2026-12-05T12:00:00Z")).toBeNull();
  });
});

describe("leader finished trades are signal-ended (round 4, decision 5)", () => {
  it("splits by the relay's endedBy, and infers it on an older relay", () => {
    const bySignal = leaderPos({ id: "s", state: "closed", endedBy: "signal" });
    const byFollowers = leaderPos({ id: "f", state: "closed", endedBy: "followers", resultPct: null });
    const open = leaderPos({ id: "o", state: "open" });
    const old = leaderPos({ id: "x", state: "closed", vaults: 2, exitedByWithdrawal: 1, exitedByOwner: 1 });
    delete (old as { endedBy?: unknown }).endedBy;
    const partly = leaderPos({ id: "p", state: "closed", vaults: 2, exitedByWithdrawal: 1 });
    delete (partly as { endedBy?: unknown }).endedBy;
    expect(leaderEndedBy(old)).toBe("followers");
    expect(leaderEndedBy(partly)).toBe("signal");
    const split = splitFinished([bySignal, byFollowers, open, old, partly]);
    expect(split.bySignal.map((p) => p.id)).toEqual(["s", "p"]);
    expect(split.byFollowers.map((p) => p.id)).toEqual(["f", "x"]);
    expect(endedByFollowersLine(1)).toBe("1 trade ended when followers exited on their own");
    expect(endedByFollowersLine(3)).toBe("3 trades ended when followers exited on their own");
  });
});

describe("resultSeries", () => {
  const at = (h: string) => `2026-12-07T${h}:00:00Z`;
  const trade = (id: string, h: string, pct: string | null) => closedVault({ id, closedAt: at(h), resultPct: pct });

  it("orders by close time and keeps a running total", () => {
    const s = resultSeries([trade("a", "10", "2.5"), trade("b", "09", "-1.99"), trade("c", "11", "1")]);
    expect(s.points.map((p) => p.id)).toEqual(["b", "a", "c"]);
    expect(s.points.map((p) => p.total)).toEqual([-1.99, 0.51, 1.51]);
    expect(s.points[0]).toMatchObject({ asset: "XLM", at: at("09"), pct: -1.99 });
    expect(s.skipped).toBe(0);
    expect(s.capped).toBe(false);
  });

  it("counts a closed trade without a result as skipped and ignores open ones", () => {
    const s = resultSeries([trade("a", "09", null), openVault()]);
    expect(s.points).toEqual([]);
    expect(s.skipped).toBe(1);
  });

  it("leaves out leader trades that ended when followers exited, without counting them", () => {
    const s = resultSeries([leaderPos({ id: "f", endedBy: "followers", resultPct: null }), leaderPos({ id: "s", endedBy: "signal", resultPct: "1.00" })]);
    expect(s.points.map((p) => p.id)).toEqual(["s"]);
    expect(s.skipped).toBe(0);
  });

  it("is capped when the list reached the limit", () => {
    expect(resultSeries([trade("a", "09", "1"), trade("b", "10", "1")], 2).capped).toBe(true);
    expect(resultSeries([trade("a", "09", "1")], 2).capped).toBe(false);
  });
});

