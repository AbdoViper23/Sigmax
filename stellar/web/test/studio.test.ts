import { describe, expect, it } from "vitest";

import { formatDuration, proposalsOf, type Governance } from "@/lib/network";
import { countResults, plainReason, publishErrors, sizeBpsOf, xIntentUrl, type PublishInput } from "@/lib/studio";

const form = (over: Partial<PublishInput> = {}): PublishInput => ({
  kind: "entry",
  base: "XLM",
  quote: "USDC",
  sizePct: "10",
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

  it("builds the X intent with the text and the profile URL", () => {
    const url = new URL(xIntentUrl("hello", "https://example.org/leaders/GABC"));
    expect(url.origin + url.pathname).toBe("https://twitter.com/intent/tweet");
    expect(url.searchParams.get("url")).toBe("https://example.org/leaders/GABC");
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
