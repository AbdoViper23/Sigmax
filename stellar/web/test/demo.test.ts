import { StrKey } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildDemoData, demoAddressFor, type DemoData } from "@/lib/demo/data";
import { DEMO } from "@/lib/demo/flag";
import { demoAnswer, demoSignMessage, demoToken } from "@/lib/demo/relay";
import { RELAY_URL } from "@/lib/deployment";
import { verifiedDomain } from "@/lib/leaders";
import { decryptNotebook, deriveNotebookKey, notebookKeyMessage, readNote } from "@/lib/notebook";
import { parseVaultOutcomes, parseVaultSummary } from "@/lib/portfolio";
import { parsePositions } from "@/lib/positions";
import { request } from "@/lib/relay";
import { isSessionChallenge } from "@/lib/session";
import { base64ToBytes, verifySep53 } from "@/lib/wallet/signature";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const d: DemoData = buildDemoData(NOW);
const HEX64 = /^[0-9a-f]{64}$/;
const isAccount = (a: string) => StrKey.isValidEd25519PublicKey(a);
const isContract = (a: string) => StrKey.isValidContract(a);
const sum = (xs: (string | null)[]) => xs.reduce((s, x) => s + Number(x ?? 0), 0);
const listed = () => d.leaders.filter((l) => l.listed);

describe("demo dataset", () => {
  it("uses only valid strkeys and 64-hex hashes", () => {
    const accounts = [d.follower, d.admin, d.otherOwner, d.deployment.admin, d.health.relayer, ...d.health.channels, ...d.leaders.map((l) => l.address)];
    accounts.push(...d.applications.pending.map((a) => a.address), ...d.applications.decided.map((a) => a.address), ...d.applications.approved);
    const contracts = [...Object.values(d.deployment.contracts), d.deployment.oracle, ...Object.values(d.deployment.assets).map((a) => a.token)];
    contracts.push(...d.deployment.venues.map((v) => v.pool), ...d.vaults.map((v) => v.vault), ...d.otherVaults);
    const hashes = [...Object.values(d.deployment.wasm ?? {})];
    for (const l of d.leaders) {
      for (const s of l.signals) {
        hashes.push(s.commitment, s.tx);
        contracts.push(...s.vaults);
      }
      for (const t of [...l.ownTrades, ...l.publicTrades]) {
        contracts.push(t.vault, t.pool, t.tokenIn, t.tokenOut);
        hashes.push(t.tx, t.signal);
      }
    }
    for (const v of d.vaults) {
      for (const t of v.activity) hashes.push(t.tx);
      for (const p of v.positions) contracts.push(p.vault, p.asset, p.fundingAsset);
    }
    expect(accounts.every(isAccount)).toBe(true);
    expect(contracts.every(isContract)).toBe(true);
    expect(hashes.every((h) => HEX64.test(h))).toBe(true);
    expect(d.health.enclave).toMatchObject({ signing_key: Buffer.from(d.enclave.signingKey).toString("hex") });
  });

  it("never reuses the live Testnet deployment's addresses", async () => {
    const live = (await import("../../deployments/testnet.json")).default;
    const text = JSON.stringify([d.deployment, d.leaders.map((l) => l.address), d.vaults.map((v) => v.vault)]);
    for (const a of [...Object.values(live.contracts), live.oracle, live.admin, ...Object.values(live.assets).map((a) => a.token), ...live.venues.map((v) => v.pool)]) {
      expect(text).not.toContain(a);
    }
  });

  it("lists four leaders, each with 6 to 14 finished trades whose results add up to a profit", () => {
    expect(listed()).toHaveLength(4);
    for (const l of listed()) {
      expect(l.closed.length).toBeGreaterThanOrEqual(6);
      expect(l.closed.length).toBeLessThanOrEqual(14);
      expect(sum(l.closed.map((p) => p.resultPct))).toBeGreaterThan(0);
      for (const p of l.closed) {
        const r = Number(p.resultPct);
        expect(r >= 0.8 && r <= 9 ? true : r <= -0.6 && r >= -4).toBe(true);
      }
    }
    // The featured leader (first by "Most followed") is clearly profitable.
    const featured = [...listed()].sort((a, b) => b.summary.followers - a.summary.followers)[0]!;
    expect(featured).toBe(d.leaders[0]);
    expect(sum(featured.closed.map((p) => p.resultPct))).toBeGreaterThan(10);
    expect(d.leaders.filter((l) => !l.listed)).toHaveLength(1);
  });

  it("trades at least four distinct pairs", () => {
    const pairs = new Set(d.leaders.flatMap((l) => l.closed.map((p) => `${p.asset}/${p.fundingAsset}`)));
    expect(pairs.size).toBeGreaterThanOrEqual(4);
  });

  it("derives each leader's stats from its signals", () => {
    for (const l of d.leaders) {
      expect(l.summary.signals).toBe(l.signals.length);
      expect(l.summary.copiedTrades).toBe(l.signals.reduce((n, s) => n + s.submitted, 0));
      expect(l.summary.lastSignalAt).toBe(new Date(l.signals[0]!.at).toISOString());
      expect(l.closed.length + l.open.length).toBe(l.signals.filter((s) => s.kind === "entry").length);
    }
  });

  it("gives the follower two vaults whose balances are what their deposits and trades left", () => {
    expect(d.vaults).toHaveLength(2);
    expect(d.vaults.map((v) => v.leader)).toEqual([d.leaders[0]!.address, d.leaders[1]!.address]);
    const usdc = d.deployment.assets.USDC!.token;
    for (const v of d.vaults) {
      const flows = sum(v.summary.deposits.map((f) => f.amount)) - sum(v.summary.withdrawals.map((f) => f.amount));
      const traded = v.positions.reduce((s, p) => s + Number(p.received) - Number(p.spent), 0);
      expect(Number(v.state.balances[usdc])).toBe(flows + traded);
      for (const [token, balance] of Object.entries(v.state.balances)) {
        expect(balance >= 0n).toBe(true);
        if (token === usdc) continue;
        const held = v.positions.filter((p) => p.state === "open" && p.asset === token).reduce((s, p) => s + BigInt(p.holding ?? "0"), 0n);
        expect(balance).toBe(held);
      }
      expect(v.state.owner).toBe(d.follower);
      expect(v.state.policy.expiresAt > BigInt(NOW / 1000)).toBe(true);
    }
    const open = d.vaults.flatMap((v) => v.positions.filter((p) => p.state === "open"));
    expect(open.length).toBeGreaterThanOrEqual(2);
    expect(open.length).toBeLessThanOrEqual(3);
    expect(open.some((p) => Number(p.resultPct) > 0)).toBe(true);
    expect(open.some((p) => Number(p.resultPct) < 0 && Number(p.resultPct) > -2)).toBe(true);
    expect(d.vaults.every((v) => v.positions.some((p) => p.state === "closed"))).toBe(true);
  });

  it("serves shapes the app's own parsers accept", () => {
    for (const l of d.leaders) {
      expect(parsePositions({ positions: l.closed })).toHaveLength(l.closed.length);
      expect(parsePositions({ positions: l.open })).toHaveLength(l.open.length);
      for (const n of d.notes.get(l.address) ?? []) expect(readNote(n)).toEqual(n);
      if (l.domain) expect(verifiedDomain(d.identity.get(l.address), l.address)?.domain).toBe(l.domain);
    }
    for (const v of d.vaults) {
      expect(parsePositions({ positions: v.positions })).toHaveLength(v.positions.length);
      expect(parseVaultSummary(v.summary)).not.toBeNull();
      expect(parseVaultOutcomes(v.outcomes)).toEqual(v.outcomes);
      expect(v.outcomes.some((o) => o.status === "skipped")).toBe(true);
    }
  });

  it("connects each role as its account", () => {
    expect(demoAddressFor("visitor", d)).toBeNull();
    expect(demoAddressFor("follower", d)).toBe(d.follower);
    expect(demoAddressFor("leader", d)).toBe(d.leaders[0]!.address);
    expect(demoAddressFor("admin", d)).toBe(d.admin);
    expect(d.applications.pending.length).toBeGreaterThanOrEqual(2);
    expect(d.applications.decided.filter((a) => a.status === "rejected")).toHaveLength(1);
  });
});

describe("demo relay", () => {
  it("keeps owner-only routes for the owner's session", async () => {
    const { demoData } = await import("@/lib/demo/data");
    const live = demoData();
    const vault = live.vaults[0]!.vault;
    expect((await demoAnswer("GET", `/vaults/${vault}/positions?state=open`, null)).status).toBe(401);
    const mine = await demoAnswer("GET", `/vaults/${vault}/positions?state=open`, demoToken(live.follower));
    expect(mine.status).toBe(200);
    expect(parsePositions(mine.json)?.length).toBeGreaterThan(0);
    expect((await demoAnswer("GET", "/admin/applications", demoToken(live.follower))).status).toBe(403);
  });

  it("refuses every write", async () => {
    const { demoData } = await import("@/lib/demo/data");
    const live = demoData();
    const leader = live.leaders[0]!.address;
    for (const [method, path] of [
      ["POST", "/signals"],
      ["PUT", `/leaders/${leader}/notebook`],
      ["POST", `/vaults/${live.vaults[0]!.vault}/exits`],
      ["POST", "/applications"],
      ["POST", `/admin/leaders/${leader}`],
    ] as const) {
      const token = path.startsWith("/admin") ? demoToken(live.admin) : demoToken(path.includes("notebook") ? leader : live.follower);
      const a = await demoAnswer(method, path, token);
      expect(a.status).toBe(403);
      expect(a.json).toEqual({ error: "Disabled in the demo." });
    }
  });

  it("opens a session and the leader's notebook with the demo wallet's own signatures", async () => {
    const { demoData } = await import("@/lib/demo/data");
    const live = demoData();
    const leader = live.leaders[0]!.address;
    const c = await demoAnswer("POST", `/sessions/${leader}/challenge`, null);
    const message = (c.json as { message: string }).message;
    expect(isSessionChallenge(message, leader)).toBe(true);
    expect(verifySep53(leader, message, base64ToBytes(demoSignMessage(leader, message)))).toBe(true);

    const blob = await demoAnswer("GET", `/leaders/${leader}/notebook`, demoToken(leader));
    const ciphertext = (blob.json as { ciphertext: string }).ciphertext;
    const key = await deriveNotebookKey(base64ToBytes(demoSignMessage(leader, notebookKeyMessage(leader))), leader);
    const notes = await decryptNotebook(key, ciphertext);
    expect(notes).toHaveLength(live.leaders[0]!.signals.length);
    expect(notes.some((n) => n.kind === "entry" && n.takeProfit && n.stopLoss)).toBe(true);
  });
});

describe("demo switch", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is off unless VITE_DEMO=1, and then request() still calls the relay", async () => {
    expect(DEMO).toBe(false);
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await expect(request("/health")).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith(`${RELAY_URL}/health`, expect.objectContaining({ method: "GET" }));
  });
});
