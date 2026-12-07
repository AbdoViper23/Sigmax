import { describe, expect, it } from "vitest";

import { resolveShareOrigin } from "@/lib/deployment";
import { formatDuration, proposalsOf, type Governance } from "@/lib/network";
import type { LeaderDetail, SignalJob } from "@/lib/relay";
import {
  countResults,
  entryStatus,
  plainReason,
  profileUrl,
  publishErrors,
  recordView,
  runOutcome,
  shareText,
  signalSizeBps,
  sizeBpsOf,
  telegramShareUrl,
  xIntentUrl,
  type PublishInput,
  type SentSignal,
} from "@/lib/studio";

const form = (over: Partial<PublishInput> = {}): PublishInput => ({
  kind: "entry",
  base: "XLM",
  quote: "USDC",
  sizePct: "10",
  closeAll: true,
  closePct: "50",
  takeProfit: "",
  stopLoss: "",
  entryRef: "",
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

  it("needs an entry commitment for a close", () => {
    expect(publishErrors(form({ kind: "close" })).entryRef).toBeDefined();
    expect(publishErrors(form({ kind: "close", entryRef: "ab".repeat(32) }))).toEqual({});
  });

  it("closes all of it by default, and checks the share only for a partial close", () => {
    const ref = "ab".repeat(32);
    expect(signalSizeBps(form({ kind: "close", entryRef: ref, sizePct: "5" }))).toBe(10_000);
    expect(signalSizeBps(form({ kind: "close", entryRef: ref, closeAll: false, closePct: "25" }))).toBe(2500);
    expect(signalSizeBps(form({ sizePct: "5" }))).toBe(500);
    expect(publishErrors(form({ kind: "close", entryRef: ref, closePct: "abc" }))).toEqual({});
    expect(publishErrors(form({ kind: "close", entryRef: ref, closeAll: false, closePct: "abc" })).closePct).toBeDefined();
    // A close carries no prices: stale ones in the form are not its problem.
    expect(publishErrors(form({ kind: "close", entryRef: ref, takeProfit: "x" }))).toEqual({});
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

describe("entry status", () => {
  const E = "e".repeat(64);
  const entry = (copied?: string[]): SentSignal => ({ commitment: E, kind: "entry", at: 1, copied });
  const close = (c: string, copied: string[] | undefined, partial = false): SentSignal => ({ commitment: c, kind: "close", at: 2, entryRef: E, partial, copied });

  it("is open until a close settles", () => {
    const e = entry(["CA"]);
    expect(entryStatus(e, [e]).state).toBe("open");
    expect(entryStatus(e, [close("1", undefined), e]).state).toBe("open");
  });

  it("is closed once a full close reached every vault that copied it", () => {
    const e = entry(["CA", "CB"]);
    expect(entryStatus(e, [close("1", ["CA", "CB"]), e])).toMatchObject({ state: "closed", held: 0 });
    expect(entryStatus(e, [close("2", ["CB"]), close("1", ["CA"]), e]).state).toBe("closed");
  });

  it("says the close was skipped, and how many vaults still hold it", () => {
    const e = entry(["CA", "CB"]);
    expect(entryStatus(e, [close("1", []), e])).toMatchObject({ state: "close-skipped", held: 2 });
    expect(entryStatus(e, [close("1", ["CA"]), e])).toMatchObject({ state: "close-skipped", held: 1 });
  });

  it("never calls a partial close a close", () => {
    const e = entry(["CA"]);
    expect(entryStatus(e, [close("1", ["CA"], true), e])).toMatchObject({ state: "open", partlyClosed: true, held: 1 });
  });

  it("falls back to the index's copy count when this browser did not see the entry settle", () => {
    const e = entry();
    expect(entryStatus(e, [close("1", ["CA"]), e], new Map([[E, 2]]))).toMatchObject({ state: "close-skipped", held: 1 });
    expect(entryStatus(e, [close("1", ["CA", "CB"]), e], new Map([[E, 2]])).state).toBe("closed");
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
    expect(v.rows[0]!.status?.state).toBe("open");
  });

  it("keeps this browser's skips over a chain-only count, and gives up waiting after the grace period", () => {
    const v = recordView({ ...base, recentSignals: [sig("s1", 1)], recentTrades: [trade("s1")] }, [sent], now);
    expect(v.rows[0]!.copies).toMatchObject({ source: "relay", skipped: 1 });
    const late = recordView(base, [sent], now + 60 * 60_000);
    expect(late.signalsUpdating || late.tradesUpdating).toBe(false);
  });
});

describe("outcomes", () => {
  it("puts known reasons in plain words and keeps unknown ones", () => {
    expect(plainReason("vault is paused")).toBe("Its owner has paused copying.");
    expect(plainReason("vault reached its daily USD volume")).toMatch(/daily USD limit/);
    expect(plainReason("oracle price for XLM is stale")).toMatch(/too old/);
    expect(plainReason("something new")).toBe("Something new.");
    expect(plainReason(undefined)).toBe("No reason was given.");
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
