import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveShareOrigin } from "@/lib/deployment";
import { formatDuration, proposalsOf, type Governance } from "@/lib/network";
import type { LeaderDetail, SignalJob } from "@/lib/relay";
import type { LeaderPosition } from "@/lib/positions";
import {
  closeEntryRef,
  closeMayRetry,
  closeOutcomeLine,
  closePool,
  closeVerdict,
  finishedCount,
  ifClosedNowPct,
  newestUnlistedSignal,
  openTradesSignature,
  RECORD_REFRESH_MS,
  stuckHoldersText,
  tradeClosing,
  countResults,
  indexLagging,
  missHolding,
  nextIndexWait,
  loadHistory,
  NO_ENTRY_REF,
  ogImageUrl,
  pairKey,
  pairPosition,
  profileUrl,
  publishErrors,
  recordView,
  runOutcome,
  shareText,
  signalSizeBps,
  signalsTotal,
  sizeBpsOf,
  telegramShareUrl,
  vaultReason,
  vaultsHolding,
  xIntentUrl,
  type IndexWait,
  type PublishInput,
  type SentSignal,
} from "@/lib/studio";
import type { VaultResult } from "@/lib/relay";

const form = (over: Partial<PublishInput> = {}): PublishInput => ({
  kind: "entry",
  base: "XLM",
  quote: "USDC",
  sizePct: "10",
  closeAll: true,
  closePct: "50",
  takeProfit: "",
  stopLoss: "",
  ...over,
});

describe("studio form", () => {
  it("reads the size as basis points, within 0.01 to 100 percent", () => {
    expect(sizeBpsOf("10")).toBe(1000);
    expect(sizeBpsOf("2.5")).toBe(250);
    expect(sizeBpsOf("0.01")).toBe(1);
    expect(sizeBpsOf("100")).toBe(10_000);
    for (const bad of ["0", "100.01", "-1", "1.234", "", "abc", "1e2"]) expect(sizeBpsOf(bad)).toBeNull();
  });

  it("accepts a plain entry and flags each problem on its own field", () => {
    expect(publishErrors(form())).toEqual({});
    expect(publishErrors(form({ quote: "XLM" })).quote).toBeDefined();
    expect(publishErrors(form({ sizePct: "0" })).sizePct).toBeDefined();
    expect(publishErrors(form({ takeProfit: "0" })).takeProfit).toBeDefined();
    expect(publishErrors(form({ stopLoss: "abc" })).stopLoss).toBeDefined();
    expect(publishErrors(form({ takeProfit: "0.42", stopLoss: "0.3" }))).toEqual({});
  });

  it("publishes a close without naming an entry", () => {
    expect(publishErrors(form({ kind: "close" }))).toEqual({});
  });

  it("closes all of it by default, and checks the share only for a partial close", () => {
    expect(signalSizeBps(form({ kind: "close", sizePct: "5" }))).toBe(10_000);
    expect(signalSizeBps(form({ kind: "close", closeAll: false, closePct: "25" }))).toBe(2500);
    expect(signalSizeBps(form({ sizePct: "5" }))).toBe(500);
    expect(publishErrors(form({ kind: "close", closePct: "abc" }))).toEqual({});
    expect(publishErrors(form({ kind: "close", closeAll: false, closePct: "abc" })).closePct).toBeDefined();
    // A close carries no prices: stale ones in the form are not its problem.
    expect(publishErrors(form({ kind: "close", takeProfit: "x" }))).toEqual({});
  });
});

describe("a close's reference", () => {
  const A = "a".repeat(64);
  const B = "b".repeat(64);
  it("uses this page's latest entry in the same pair first", () => {
    const session = new Map([[pairKey("XLM", "USDC"), A]]);
    expect(closeEntryRef("XLM/USDC", session, B)).toBe(A);
  });

  it("falls back to the leader's latest signal on the relay, then to 32 zero bytes", () => {
    const session = new Map([[pairKey("USDC", "XLM"), A]]);
    expect(closeEntryRef("XLM/USDC", session, B)).toBe(B);
    expect(closeEntryRef("XLM/USDC", new Map(), B.toUpperCase())).toBe(B);
    expect(closeEntryRef("XLM/USDC", new Map(), null)).toBe(NO_ENTRY_REF);
    expect(closeEntryRef("XLM/USDC", new Map(), "not-hex")).toBe(NO_ENTRY_REF);
    expect(NO_ENTRY_REF).toMatch(/^0{64}$/);
  });
});

describe("history in this browser", () => {
  const G = "GLEADER";
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  afterEach(() => store.clear());

  it("loads rows stored before closes stopped naming an entry, without their old fields", () => {
    store.set(
      `sigmax.signals.${G}`,
      JSON.stringify([
        { commitment: "c2", kind: "close", at: 2, commitTx: "t2", entryRef: "e".repeat(64), partial: true, copied: ["CA"], skipped: 1, failed: 0 },
        { commitment: "c1", kind: "entry", at: 1, copied: ["CA"] },
        { commitment: "c0", kind: "entry", at: 0 },
      ]),
    );
    const rows = loadHistory(G);
    expect(rows).toEqual([
      { commitment: "c2", kind: "close", at: 2, commitTx: "t2", copied: ["CA"], skipped: 1, failed: 0 },
      { commitment: "c1", kind: "entry", at: 1, copied: ["CA"], skipped: 0, failed: 0 },
      { commitment: "c0", kind: "entry", at: 0 },
    ]);
  });

  it("skips malformed rows and survives a broken store", () => {
    store.set(`sigmax.signals.${G}`, JSON.stringify([null, 3, { commitment: 1 }, { commitment: "x", kind: "other", at: 1 }, { commitment: "y", kind: "entry", at: 1, copied: [1] }]));
    expect(loadHistory(G)).toEqual([]);
    store.set(`sigmax.signals.${G}`, "{not json");
    expect(loadHistory(G)).toEqual([]);
  });
});

const job = (status: SignalJob["status"], statuses: ("submitted" | "skipped" | "failed")[]): SignalJob => ({
  commitment: "c",
  receivedAt: 0,
  status,
  results: statuses.map((s, i) => ({ vault: `C${i}`, status: s, attempts: 1 })),
});

describe("run outcome", () => {
  const settled = (j: SignalJob | undefined) => runOutcome({ step: "settled", job: j, jobLost: !j });
  it("names a run that reached no vault apart from one with no followers", () => {
    expect(runOutcome({ step: "copying", job: job("executing", []), jobLost: false })).toBeNull();
    expect(settled(job("done", ["submitted"]))).toBe("copied");
    expect(settled(job("done", ["submitted", "skipped"]))).toBe("some");
    expect(settled(job("done", ["skipped"]))).toBe("reached-none");
    expect(settled(job("partial", ["failed", "skipped"]))).toBe("reached-none");
    expect(settled(job("done", []))).toBe("no-followers");
    expect(settled(job("failed", []))).toBe("relay-failed");
    expect(settled(undefined)).toBe("lost");
  });
});

describe("where followers stand", () => {
  const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
  const detail = (extra: Record<string, unknown> = {}) =>
    ({ address: "G", signals: 3, lastSignalAt: null, followers: 2, delegatedUsd: "0", copiedTrades: 0, homeDomain: null, verified: false, recentSignals: [], recentTrades: [], ...extra }) as LeaderDetail;

  it("reads how many follower vaults hold the asset, by contract id", () => {
    expect(vaultsHolding(detail({ holdings: { [XLM]: { vaults: 2 } } }), "XLM")).toBe(2);
    // A token no follower lists is absent: none holds it.
    expect(vaultsHolding(detail({ holdings: {} }), "XLM")).toBe(0);
  });

  it("says nothing when the relay does not send holdings", () => {
    expect(vaultsHolding(detail(), "XLM")).toBeNull();
    expect(vaultsHolding(undefined, "XLM")).toBeNull();
    expect(vaultsHolding(detail({ holdings: { [XLM]: { vaults: "2" } } }), "XLM")).toBeNull();
  });

  it("counts every signal, from signalsTotal when the relay sends it", () => {
    expect(signalsTotal(detail())).toBe(3);
    expect(signalsTotal(detail({ signalsTotal: 250 }))).toBe(250);
  });

  it("names the last close from this browser and its outcome", () => {
    const close: SentSignal = { commitment: "c", kind: "close", at: 2, copied: ["CA", "CB"], skipped: 1, failed: 0 };
    const entry: SentSignal = { commitment: "e", kind: "entry", at: 1 };
    expect(pairPosition(detail(), "XLM", [close, entry], false).lastClose).toBe(close);
    expect(pairPosition(detail(), "XLM", [entry], false).lastClose).toBeNull();
    expect(closeOutcomeLine(close)).toBe("sold in 2 vaults, 1 skipped");
    expect(closeOutcomeLine({ ...close, copied: [], skipped: 0, failed: 2 })).toBe("no vault sold, 2 failed");
    expect(closeOutcomeLine({ ...close, copied: undefined })).toBeNull();
  });
});

describe("record view", () => {
  const now = 1_800_000_000_000;
  const base: LeaderDetail = { address: "G", signals: 1, lastSignalAt: null, followers: 1, delegatedUsd: "0", copiedTrades: 0, homeDomain: null, verified: false, recentSignals: [], recentTrades: [] };
  const sig = (commitment: string, submitted: number, source: "relay" | "chain" = "chain") => ({
    commitment,
    seq: 1,
    committedAt: new Date(now - 60_000).toISOString(),
    ledger: 1,
    tx: "t",
    vaults: { submitted, skipped: source === "relay" ? 0 : null, failed: source === "relay" ? 0 : null, source },
  });
  const trade = (signal: string) => ({ vault: "CA", signal, leader: "G", pool: "P", tokenIn: "a", tokenOut: "b", amountIn: "1", amountOut: "1", minOut: "1", usdValue: "1", tx: "x", ledger: 1, at: "" });
  const sent: SentSignal = { commitment: "s1", kind: "entry", at: now - 30_000, commitTx: "t1", copied: ["CA"], skipped: 1, failed: 0 };

  it("flags counts the index has not caught up with, and lists the signal from this browser meanwhile", () => {
    const v = recordView(base, [sent], now);
    expect(v.signalsUpdating).toBe(true);
    expect(v.tradesUpdating).toBe(true);
    expect(v.rows[0]).toMatchObject({ commitment: "s1", indexed: false, copies: { submitted: 1, skipped: 1, source: "relay" } });
  });

  it("stops flagging once the signal and its trades are indexed", () => {
    const v = recordView({ ...base, copiedTrades: 1, recentSignals: [sig("s1", 1, "relay")], recentTrades: [trade("s1")] }, [sent], now);
    expect(v.signalsUpdating).toBe(false);
    expect(v.tradesUpdating).toBe(false);
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]).toMatchObject({ kind: "entry", indexed: true });
  });

  it("knows the copies are indexed from the signal's own count, not from public trades (which leave out open trades)", () => {
    // The relay's public record lists no swap of an open trade: the signal's count is what tells.
    const v = recordView({ ...base, recentSignals: [sig("s1", 1, "relay")], recentTrades: [] }, [sent], now);
    expect(v.tradesUpdating).toBe(false);
    const behind = recordView({ ...base, recentSignals: [sig("s1", 0, "chain")], recentTrades: [] }, [sent], now);
    expect(behind.tradesUpdating).toBe(true);
  });

  it("waits for the index's own trade count, not the relay's job (which counts the copies first)", () => {
    const wait: IndexWait = { count: 6, commitment: "s1", kind: "entry", base: "XLM", copied: 1, at: now - 30_000 };
    // The job already says 1 copied (the signal's count), but the chain index still counts 5 swaps.
    const lagging = recordView({ ...base, copiedTrades: 5, recentSignals: [sig("s1", 1, "relay")] }, [sent], now, wait);
    expect(lagging.tradesUpdating).toBe(true);
    const caught = recordView({ ...base, copiedTrades: 6, recentSignals: [sig("s1", 1, "relay")] }, [sent], now, wait);
    expect(caught.tradesUpdating).toBe(false);
  });

  it("carries the relay's reason codes onto the row", () => {
    const v = recordView({ ...base, recentSignals: [{ ...sig("s9", 0, "relay"), reasons: { below_min_size: 2 } }] }, [], now);
    expect(v.rows[0]!.reasons).toEqual({ below_min_size: 2 });
  });

  it("keeps this browser's skips over a chain-only count, and gives up waiting after the grace period", () => {
    const v = recordView({ ...base, recentSignals: [sig("s1", 1)], recentTrades: [trade("s1")] }, [sent], now);
    expect(v.rows[0]!.copies).toMatchObject({ source: "relay", skipped: 1 });
    const late = recordView(base, [sent], now + 60 * 60_000);
    expect(late.signalsUpdating || late.tradesUpdating).toBe(false);
  });
});

describe("index wait", () => {
  const now = 1_800_000_000_000;
  const run = { commitment: "c", kind: "entry" as const, base: "XLM", copied: 2, at: now };

  it("adds the run's copies to the count when it started", () => {
    expect(nextIndexWait(null, 5, run, now).count).toBe(7);
  });

  it("builds on a previous wait the index has not reached yet", () => {
    const first = nextIndexWait(null, 5, run, now);
    // The second run started while the index still counted 5: the first run's 2 swaps come first.
    expect(nextIndexWait(first, 5, { ...run, commitment: "d", copied: 1, at: now + 1000 }, now + 1000).count).toBe(8);
    // It had caught up when the second run started: no double count.
    expect(nextIndexWait(first, 7, { ...run, commitment: "d", copied: 1, at: now + 1000 }, now + 1000).count).toBe(8);
  });

  it("never counts the same run twice (its job is read again after Lock or unlock)", () => {
    const first = nextIndexWait(null, 5, run, now);
    expect(nextIndexWait(first, 5, { ...run, at: now + 5000 }, now + 5000)).toBe(first);
  });

  it("lags until the index counts it, and stops after the grace period", () => {
    const wait = nextIndexWait(null, 5, run, now);
    expect(indexLagging(wait, 5, now + 1000)).toBe(true);
    expect(indexLagging(wait, 7, now + 1000)).toBe(false);
    expect(indexLagging(wait, 5, now + 60 * 60_000)).toBe(false);
    expect(indexLagging(null, 5, now)).toBe(false);
    expect(indexLagging(wait, undefined, now)).toBe(false);
  });
});

describe("a close's verdict", () => {
  const sold: VaultResult = { vault: "CA", status: "submitted", attempts: 1 };
  const none: VaultResult = { vault: "CB", status: "skipped", reason: "no_balance", attempts: 1 };
  const paused: VaultResult = { vault: "CC", status: "skipped", reason: "paused", attempts: 1 };

  it("never calls a vault that held nothing 'still in the position'", () => {
    expect(missHolding("no_balance", 5n)).toBe("none");
    expect(missHolding("paused", 0n)).toBe("none");
    expect(missHolding("paused", 3n)).toBe("holds");
    expect(missHolding("paused", undefined)).toBe("unknown");
    expect(missHolding("paused", null)).toBe("unreadable");
    expect(closeVerdict([sold, none], () => undefined)).toMatchObject({ tone: "sold-all", sold: 1, heldNone: 1, stillHolding: 0 });
    expect(closeVerdict([none, { ...none, vault: "CD" }], () => undefined)).toMatchObject({ tone: "nothing", heldNone: 2 });
  });

  it("is amber only when a vault that did not sell still holds the asset", () => {
    expect(closeVerdict([sold, none, paused], (v) => (v === "CC" ? 10n : undefined))).toMatchObject({ tone: "holding", stillHolding: 1, heldNone: 1 });
    expect(closeVerdict([sold, paused], () => 0n)).toMatchObject({ tone: "sold-all", heldNone: 1 });
    expect(closeVerdict([sold, paused], () => undefined)).toMatchObject({ tone: "reading", unknown: 1 });
    expect(closeVerdict([sold, paused], () => null)).toMatchObject({ tone: "unread", unreadable: 1 });
    expect(closeVerdict([], () => undefined).tone).toBe("empty");
  });
});

describe("outcomes", () => {
  it("words a vault's reason code as a sentence, and never shows free text", () => {
    expect(vaultReason("below_min_size")).toBe("The trade was below this vault's minimum size.");
    expect(vaultReason("paused")).toBe("Copying was paused.");
    expect(vaultReason("vault holds none of the asset to sell")).toBe("The copy did not go through.");
    expect(vaultReason(null)).toBe("The copy did not go through.");
    expect(vaultReason(undefined)).toBe("The copy did not go through.");
  });

  it("counts results by status", () => {
    const r = (status: "submitted" | "skipped" | "failed") => ({ vault: "C", status, attempts: 1 });
    expect(countResults([r("submitted"), r("skipped"), r("submitted"), r("failed")])).toEqual({ submitted: 2, skipped: 1, failed: 1 });
  });

  it("puts the leader's real counts in the post, leaving zeros out", () => {
    expect(shareText()).not.toMatch(/\d/);
    expect(shareText({ signals: 7, followers: 0, copiedTrades: 1 })).toMatch(/7 signals on the record, 1 copied trade\./);
    expect(shareText({ signals: 0, followers: 0, copiedTrades: 0 })).toBe(shareText());
  });

  it("names a verified domain in full in the post", () => {
    const domain = "trading-desk.long-domain-name.io";
    expect(shareText({ signals: 2, followers: 1, copiedTrades: 0 }, domain)).toContain(`as ${domain} (verified)`);
    expect(shareText(null, null)).not.toMatch(/verified/);
  });

  it("asks for the preview image under the relay's own version, so it is never a stale card", () => {
    const G = "GABC";
    expect(ogImageUrl(G, { signals: 26, followers: 1, copiedTrades: 3 }, "https://s.example")).toBe("https://s.example/l/GABC/og.png?v=26-1-3");
    expect(ogImageUrl(G, { signals: 0, followers: 0, copiedTrades: 0 }, "https://s.example")).toBe("https://s.example/l/GABC/og.png?v=new");
    // Relays that count finished trades add them to the version, as their share page does.
    expect(ogImageUrl(G, { signals: 26, followers: 1, copiedTrades: 3, finishedTrades: 2 }, "https://s.example")).toBe("https://s.example/l/GABC/og.png?v=26-1-3-2");
    expect(ogImageUrl(G, { signals: 0, followers: 0, copiedTrades: 0, finishedTrades: 0 }, "https://s.example")).toBe("https://s.example/l/GABC/og.png?v=new");
  });

  it("asks for the image under the exact ?v= the relay's /l/ page serves, from the record's public counts", () => {
    // What the relay answered for one leader: `GET /leaders/:a` and the `og:image` of `GET /l/:a`.
    const G = "GAWDI7743MHYYHXL3NXTQWQ76WZJOLQZXPC7DU4MORMRZT6TMK75JV4P";
    const served = `http://localhost:8788/l/${G}/og.png?v=79-1-13-4`;
    const detail = { address: G, signals: 79, followers: 1, copiedTrades: 13, finishedTrades: 4, endedByFollowers: 3 };
    const own = { ...detail, holdings: { XLM: { vaults: 1 } } };
    const url = (d: typeof detail) => new URL(ogImageUrl(G, { signals: d.signals, followers: d.followers, copiedTrades: d.copiedTrades, finishedTrades: d.finishedTrades }, "http://127.0.0.1:8788"));
    for (const d of [detail, own]) {
      // Same path and query; only the origin may differ (the relay names its public origin).
      expect(url(d).pathname + url(d).search).toBe(new URL(served).pathname + new URL(served).search);
    }
    // Followers' own exits are not finished trades of the leader: they stay out of the version.
    expect(url({ ...detail, endedByFollowers: 9 }).search).toBe("?v=79-1-13-4");
  });

  it("reads the record again while the studio is open, so a signal from another browser moves the counts and the image", () => {
    expect(RECORD_REFRESH_MS).toBeGreaterThan(0);
    expect(RECORD_REFRESH_MS).toBeLessThanOrEqual(30_000);
  });

  it("shares the relay's /l/ page, never the SPA profile path", () => {
    const G = "GAWDI7743MHYYHXL3NXTQWQ76WZJOLQZXPC7DU4MORMRZT6TMK75JV4P";
    expect(profileUrl(G, "https://share.example")).toBe(`https://share.example/l/${G}`);
    expect(profileUrl(G)).toMatch(new RegExp(`^https?://[^/]+/l/${G}$`));
  });

  it("takes the share origin from VITE_SHARE_ORIGIN, else the relay, never a relative one", () => {
    expect(resolveShareOrigin("https://app.example/", "http://relay:8788")).toBe("https://app.example");
    expect(resolveShareOrigin(undefined, "http://relay:8788")).toBe("http://relay:8788");
    expect(resolveShareOrigin("", "http://relay:8788")).toBe("http://relay:8788");
    expect(resolveShareOrigin("  ", "http://relay:8788/")).toBe("http://relay:8788");
  });

  it("builds the Telegram share link", () => {
    const url = new URL(telegramShareUrl("hi", "https://example.org/l/GABC"));
    expect(url.origin + url.pathname).toBe("https://t.me/share/url");
    expect(url.searchParams.get("url")).toBe("https://example.org/l/GABC");
  });

  it("builds the X intent with the text and the profile URL", () => {
    const url = new URL(xIntentUrl("hello", "https://example.org/l/GABC"));
    expect(url.origin + url.pathname).toBe("https://twitter.com/intent/tweet");
    expect(url.searchParams.get("url")).toBe("https://example.org/l/GABC");
    expect(url.searchParams.get("text")).toBe("hello");
  });
});

describe("network", () => {
  it("formats durations", () => {
    expect(formatDuration(1)).toBe("1 second");
    expect(formatDuration(60)).toBe("1 minute");
    expect(formatDuration(90_000)).toBe("1 day 1 hour");
  });

  it("lists every pending proposal", () => {
    const g: Governance = {
      contracts: [
        { contract: "signalRegistry", address: "C1", wasmHash: "a", expectedWasm: "a", admin: "G", timelockSecs: 60, pendingAdmin: { admin: "GNEW", effectiveAt: 10n }, pendingUpgrade: null },
        { contract: "vaultFactory", address: "C2", wasmHash: "b", expectedWasm: "b", admin: "G", timelockSecs: 60, pendingAdmin: null, pendingUpgrade: { wasmHash: "ff", effectiveAt: 20n } },
      ],
      pendingKeys: { signingKey: "aa", encryptionKey: "bb", effectiveAt: 30n },
      pendingDefaults: null,
      vaultWasm: "c",
      ledgerTime: 0,
      ledger: 1,
    };
    const list = proposalsOf(g);
    expect(list.map((p) => p.contract)).toEqual(["Signal Registry", "Vault Factory", "Enclave Registry"]);
    expect(list.map((p) => p.effectiveAt)).toEqual([10, 20, 30]);
  });
});

describe("a close that left a vault holding the asset", () => {
  const sold: VaultResult = { vault: "CA", status: "submitted", attempts: 1 };
  const paused: VaultResult = { vault: "CC", status: "skipped", reason: "paused", attempts: 1 };
  const expired: VaultResult = { vault: "CE", status: "skipped", reason: "expired", attempts: 1 };
  const depth: VaultResult = { vault: "CD", status: "skipped", reason: "pool_depth", attempts: 1 };
  const failed: VaultResult = { vault: "CF", status: "failed", reason: "other", attempts: 3 };

  it("offers closing again only where the reason can change", () => {
    expect(closeMayRetry(depth)).toBe(true);
    expect(closeMayRetry({ ...depth, reason: "price_band" })).toBe(true);
    expect(closeMayRetry({ ...depth, reason: "other" })).toBe(true);
    expect(closeMayRetry({ ...depth, reason: "an old relay's own words" })).toBe(true);
    expect(closeMayRetry(failed)).toBe(true);
    expect(closeMayRetry(paused)).toBe(false);
    expect(closeMayRetry(expired)).toBe(false);
    expect(closeMayRetry(sold)).toBe(false);
  });

  it("counts paused and expired holders apart, and says why closing again would not help", () => {
    const v = closeVerdict([sold, paused], () => 38n);
    expect(v).toMatchObject({ tone: "holding", stillHolding: 1, retryable: 0, paused: 1 });
    expect(stuckHoldersText(v, "XLM")).toBe("That follower paused copying. Their vault keeps the XLM until they exit it from their vault page.");
    const e = closeVerdict([expired, { ...expired, vault: "CG" }], () => 5n);
    expect(stuckHoldersText(e, "XLM")).toMatch(/^Those followers' copying period has ended\. Their vaults keep the XLM until each owner exits it/);
    const mixed = closeVerdict([paused, depth], () => 5n);
    expect(mixed).toMatchObject({ stillHolding: 2, retryable: 1, paused: 1 });
    expect(stuckHoldersText(mixed, "XLM")).toBeNull();
  });
});

describe("closes in this browser's history", () => {
  it("says a vault that held none apart from a skip", () => {
    const close: SentSignal = { commitment: "c", kind: "close", at: 1, copied: ["CA"], skipped: 2, failed: 0, heldNone: 1 };
    expect(closeOutcomeLine(close)).toBe("sold in 1 vault, 1 held none, 1 skipped");
    expect(closeOutcomeLine({ ...close, skipped: 1 })).toBe("sold in 1 vault, 1 held none");
  });

  it("keeps the held-none count across reloads, never above the skips", () => {
    localStorage.setItem("sigmax.signals.GHN", JSON.stringify([{ commitment: "c", kind: "close", at: 1, copied: [], skipped: 1, failed: 0, heldNone: 4 }]));
    expect(loadHistory("GHN")[0]).toMatchObject({ skipped: 1, heldNone: 1 });
    localStorage.removeItem("sigmax.signals.GHN");
  });

  it("puts this browser's held-none count on a record row as the no_balance reason", () => {
    const data = { signals: 0, signalsTotal: 0, copiedTrades: 0, recentSignals: [], recentTrades: [] } as unknown as LeaderDetail;
    const view = recordView(data, [{ commitment: "c", kind: "close", at: 1_000, commitTx: "t", copied: ["CA"], skipped: 1, failed: 0, heldNone: 1 }], 2_000);
    expect(view.rows[0]?.reasons).toEqual({ no_balance: 1 });
  });
});

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

const lpos = (over: Partial<LeaderPosition> = {}): LeaderPosition =>
  ({
    id: "p1",
    leader: "GL",
    asset: XLM,
    fundingAsset: USDC,
    assetDecimals: 7,
    fundingDecimals: 7,
    state: "open",
    openedAt: "2026-12-07T00:00:00Z",
    complete: true,
    priced: true,
    spent: "200000000",
    bought: "1672240800",
    sold: "0",
    received: "0",
    avgEntryPrice: "0.1196000",
    avgExitPrice: null,
    holding: "1672240800",
    currentPrice: "0.1250000",
    currentValue: "209030100",
    resultPct: "4.51",
    poolFeeBps: 100,
    vaults: 2,
    vaultsOpen: 2,
    exitedByWithdrawal: 0,
    entries: [],
    exits: [],
    ...over,
  }) as LeaderPosition;

describe("if closed now", () => {
  it("is the pool's quote for the whole holding over what the entries paid", () => {
    // 200 USDC bought 167.22 XLM; the pool pays 205 USDC for all of it: +2.5%.
    expect(ifClosedNowPct(lpos(), 2_050_000_000n / 10n)).toBeCloseTo(2.5, 6);
    expect(ifClosedNowPct(lpos(), 190_000_000n)).toBeCloseTo(-5, 6);
  });

  it("counts what earlier sells received, as the realized result will", () => {
    // Half was sold for 110 USDC; the pool pays 95 for the rest: (110 + 95) / 200 - 1 = +2.5%.
    const p = lpos({ sold: "836120400", received: "110000000", holding: "836120400" });
    expect(ifClosedNowPct(p, 95_000_000n)).toBeCloseTo(2.5, 6);
  });

  it("says nothing without a quote or the figures it needs", () => {
    expect(ifClosedNowPct(lpos(), undefined)).toBeNull();
    expect(ifClosedNowPct(lpos(), null)).toBeNull();
    expect(ifClosedNowPct(lpos({ holding: "0" }), 1n)).toBeNull();
    expect(ifClosedNowPct(lpos({ holding: null }), 1n)).toBeNull();
    expect(ifClosedNowPct(lpos({ spent: "0" }), 1n)).toBeNull();
  });

  it("asks the deployment's pool that holds both tokens", () => {
    const pool = closePool(XLM, USDC);
    expect(pool).not.toBeNull();
    expect(pool!.inIdx).not.toBe(pool!.outIdx);
    expect(closePool(XLM, XLM)).toBeNull();
    expect(closePool("CNOTATOKEN", USDC)).toBeNull();
  });
});

describe("a trade being closed from the studio", () => {
  const idle = { kind: "entry" as const, step: "idle" as const, base: "", closeBps: null };
  const wait: IndexWait = { count: 9, commitment: "c", kind: "close", base: "XLM", copied: 1, full: true, at: 1 };

  it("reads Closing while its close is copying, then until the index has read the sells", () => {
    expect(tradeClosing("XLM", { kind: "close", step: "copying", base: "XLM", closeBps: 10_000 }, null, false)).toEqual({ full: true, copied: 0 });
    expect(tradeClosing("XLM", { kind: "close", step: "signing", base: "XLM", closeBps: 10_000 }, null, false)).toBeNull();
    expect(tradeClosing("XLM", idle, wait, true)).toEqual({ full: true, copied: 1 });
    expect(tradeClosing("XLM", idle, wait, false)).toBeNull();
    expect(tradeClosing("BTC", idle, wait, true)).toBeNull();
    expect(tradeClosing("XLM", idle, { ...wait, kind: "entry" }, true)).toBeNull();
  });

  it("tells a partial close from a full one", () => {
    expect(tradeClosing("XLM", idle, { ...wait, full: false }, true)).toEqual({ full: false, copied: 1 });
    expect(tradeClosing("XLM", { kind: "close", step: "copying", base: "XLM", closeBps: 5_000 }, null, false)?.full).toBe(false);
  });

  it("notices a follower leaving between two reads of the open trades", () => {
    const a = openTradesSignature([lpos()]);
    expect(openTradesSignature([lpos()])).toBe(a);
    expect(openTradesSignature([lpos({ vaultsOpen: 1 })])).not.toBe(a);
    expect(openTradesSignature([])).not.toBe(a);
    expect(openTradesSignature(undefined)).toBeNull();
  });
});

describe("an open trade's signals and the record", () => {
  const leg = (signalSeq: number | null) => ({ signalSeq, at: "2026-12-07T07:40:29Z", vaults: 1, amountIn: "20888830", amountOut: "175058000" });
  const listed = (...seqs: number[]) => seqs.map((seq) => ({ seq }));

  it("names a just-published signal the record does not list yet, so the record is read again", () => {
    // The live case: Signal 79's swap was indexed after the studio last read its record (up to 78).
    expect(newestUnlistedSignal([lpos({ entries: [leg(79)] })], listed(78, 77, 76))).toBe(79);
    expect(newestUnlistedSignal([lpos({ entries: [leg(79)], exits: [leg(80)] }), lpos({ id: "p2", entries: [leg(81)] })], listed(78))).toBe(81);
  });

  it("asks nothing once the record lists it, or for a trade older than the record's window", () => {
    expect(newestUnlistedSignal([lpos({ entries: [leg(79)] })], listed(79, 78))).toBeNull();
    // An open trade whose first entry is older than the newest 200 signals the record lists.
    expect(newestUnlistedSignal([lpos({ entries: [leg(6), leg(25)] })], listed(300, 299))).toBeNull();
    expect(newestUnlistedSignal([lpos({ entries: [leg(null)] })], listed(3))).toBeNull();
    expect(newestUnlistedSignal([], listed(3))).toBeNull();
    expect(newestUnlistedSignal(undefined, listed(3))).toBeNull();
    // No record yet: it is being read anyway.
    expect(newestUnlistedSignal([lpos({ entries: [leg(79)] })], undefined)).toBeNull();
  });
});

describe("finished trades", () => {
  const closed = (id: string, ended?: string) => ({ ...lpos({ id, state: "closed" }), ...(ended ? { endedBy: ended } : {}) }) as LeaderPosition;

  it("counts the relay's finishedTrades, else the signal-closed trades listed", () => {
    const detail = { finishedTrades: 7 } as unknown as LeaderDetail;
    expect(finishedCount(detail, [], 200)).toEqual({ count: 7, capped: false });
    expect(finishedCount({} as LeaderDetail, [closed("a", "signal"), closed("b", "followers")], 200)).toEqual({ count: 1, capped: false });
    expect(finishedCount(undefined, undefined, 200)).toBeNull();
    expect(finishedCount(undefined, [closed("a"), closed("b")], 2)).toEqual({ count: 2, capped: true });
  });
});
