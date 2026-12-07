import { afterEach, describe, expect, it, vi } from "vitest";

import { stellarIdenticon } from "@/lib/identicon";
import { formatAmount, formatBps, formatPercent, formatRelative, formatUsd, parseAmount, plainAmount, shortAddress, toDate, tryParseAmount } from "@/lib/format";
import { buildPolicy, defaultPolicyForm, delegationState, policyErrors } from "@/lib/policy";
import { deploymentAssets } from "@/lib/deployment";
import { networkTabFor } from "@/lib/network";
import { NAV_LINKS, navLinksFor } from "@/components/sigmax/nav";
import { relay, RelayError } from "@/lib/relay";
import { storedRoles, storeRoles, viewerRoles } from "@/lib/queries";

const LEADER = "GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO";
const VAULT = "CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72";

describe("format", () => {
  it("formats 7-decimal amounts without rounding up", () => {
    expect(formatAmount(12_345_678_9999n)).toBe("12,345.6789");
    expect(formatAmount("10000000")).toBe("1");
    expect(formatAmount(15_000_000n, { digits: 2, fixed: true })).toBe("1.50");
    expect(formatAmount(-12_500_000n)).toBe("-1.25");
    expect(formatUsd(499_700_000n)).toBe("$49.97");
    expect(formatUsd(-10_000_000n)).toBe("-$1.00");
  });

  it("parses amounts exactly and refuses more than 7 decimals", () => {
    expect(parseAmount("49.97")).toBe(499_700_000n);
    expect(parseAmount(" 1 ")).toBe(10_000_000n);
    expect(() => parseAmount("1.12345678")).toThrow(/7 decimals/);
    expect(tryParseAmount("-1")).toBeNull();
    expect(plainAmount(parseAmount("1234.5"))).toBe("1234.5");
  });

  it("formats percentages, times and addresses", () => {
    expect(formatBps(2500)).toBe("25%");
    expect(formatBps(125)).toBe("1.25%");
    expect(formatPercent(0.0123)).toBe("+1.23%");
    expect(toDate(1_700_000_000).getTime()).toBe(1_700_000_000_000);
    expect(toDate(1_700_000_000_000).getTime()).toBe(1_700_000_000_000);
    expect(toDate("2026-12-06T16:43:16Z").toISOString()).toBe("2026-12-06T16:43:16.000Z");
    expect(formatRelative(Date.now() - 3 * 60_000)).toBe("3 minutes ago");
    expect(shortAddress(LEADER)).toBe("GBHR…N5QO");
  });
});

describe("identicon (LOBSTR port)", () => {
  // Reference vectors computed with stellar-identicon-js 1.0.0's own functions.
  it.each([
    [LEADER, ["0011100", "0110110", "0100010", "0001000", "1001001", "0100010", "0111110"], "rgb(204, 165, 61)"],
    [VAULT, ["0101010", "1011101", "0111110", "0010100", "0011100", "1010101", "0111110"], "rgb(88, 61, 204)"],
  ])("matches the original for %s", (address, rows, color) => {
    const icon = stellarIdenticon(address);
    expect(icon.matrix.map((r) => r.map((x) => (x ? 1 : 0)).join(""))).toEqual(rows);
    expect(icon.color).toBe(color);
  });
});

describe("policy", () => {
  it("builds the default policy for a leader", () => {
    const p = buildPolicy(defaultPolicyForm(LEADER));
    expect(p.leader).toBe(LEADER);
    expect(p.maxTradeBps).toBe(10_000);
    expect(p.maxTradeUsd).toBe(500_000_000n);
    expect(p.assets).toEqual(deploymentAssets());
  });

  it("reports, never clamps, an oracle band above 5%", () => {
    const errors = policyErrors({ ...defaultPolicyForm(LEADER), bandPct: "5.01" }, deploymentAssets());
    expect(errors.bandPct).toMatch(/at most|from 0.01% to 5%/);
    expect(() => buildPolicy({ ...defaultPolicyForm(LEADER), bandPct: "6" })).toThrow();
  });

  it("requires the daily limit to cover one trade", () => {
    const errors = policyErrors({ ...defaultPolicyForm(LEADER), maxTradeUsd: "100", maxDailyUsd: "50" }, deploymentAssets());
    expect(errors.maxDailyUsd).toBe("Must be at least the per-trade limit.");
  });

  it("tells ending and ended delegations apart", () => {
    const now = 1_000_000;
    expect(delegationState(BigInt(now - 1), now).expired).toBe(true);
    expect(delegationState(BigInt(now + 3 * 86_400), now)).toMatchObject({ expired: false, endsSoon: true });
    expect(delegationState(BigInt(now + 30 * 86_400), now).endsSoon).toBe(false);
  });
});

describe("network tabs", () => {
  it("opens the tab that holds a section, and Enclave for anything else", () => {
    expect(networkTabFor("governance")).toBe("contracts");
    expect(networkTabFor("indexer")).toBe("market");
    expect(networkTabFor("risks")).toBe("risks");
    expect(networkTabFor("")).toBe("enclave");
    expect(networkTabFor("nope")).toBe("enclave");
  });
});

describe("navigation by role", () => {
  const paths = (roles: { leader: boolean; admin: boolean }) => navLinksFor(roles).map((l) => l.to);

  it("shows followers Leaders, Portfolio and Network", () => {
    expect(paths({ leader: false, admin: false })).toEqual(["/leaders", "/portfolio", "/network"]);
  });

  it("puts Studio third for a leader", () => {
    expect(paths({ leader: true, admin: false })).toEqual(["/leaders", "/portfolio", "/studio", "/network"]);
  });

  it("ends with Admin for the admin, after Studio when also a leader", () => {
    expect(paths({ leader: true, admin: true })).toEqual(["/leaders", "/portfolio", "/studio", "/network", "/admin"]);
    expect(paths({ leader: false, admin: true })).toEqual(["/leaders", "/portfolio", "/network", "/admin"]);
  });

  it("labels each link", () => {
    expect(navLinksFor({ leader: true, admin: true }).map((l) => l.label)).toEqual(["Leaders", "Portfolio", "Studio", "Network", "Admin"]);
  });

  it("keeps NAV_LINKS as the follower's links", () => {
    expect(NAV_LINKS.map((l) => l.to)).toEqual(["/leaders", "/portfolio", "/network"]);
  });
});

describe("viewer roles", () => {
  const A = "GAWDI7743MHYYHXL3NXTQWQ76WZJOLQZXPC7DU4MORMRZT6TMK75JV4P";
  const LEADER = { leader: true, admin: false };
  const NONE = { leader: false, admin: false };
  afterEach(() => vi.unstubAllGlobals());

  it("has no role and no request state without an address", () => {
    expect(viewerRoles(null, { isPending: true, isError: false }, LEADER)).toEqual({ ...NONE, loading: false, error: false, refreshFailed: false, nav: NONE });
  });

  it("uses the stored hint for the navigation only, while the first answer loads", () => {
    const r = viewerRoles(A, { isPending: true, isError: false }, LEADER);
    expect(r).toMatchObject({ leader: false, admin: false, loading: true, error: false });
    expect(r.nav).toEqual(LEADER);
  });

  it("follows the relay's answer once it arrives, over the hint", () => {
    const r = viewerRoles(A, { data: NONE, isPending: false, isError: false }, LEADER);
    expect(r).toMatchObject({ leader: false, loading: false, nav: NONE });
    expect(viewerRoles(A, { data: LEADER, isPending: false, isError: false }, null)).toMatchObject({ leader: true, nav: LEADER });
  });

  it("is unknown, not none, when the first read fails; and drops the hint", () => {
    expect(viewerRoles(A, { isPending: false, isError: true }, LEADER)).toMatchObject({ ...NONE, error: true, refreshFailed: false, nav: NONE });
  });

  it("keeps the last answer when a re-read fails, and says so", () => {
    expect(viewerRoles(A, { data: NONE, isPending: false, isError: true }, null)).toMatchObject({ leader: false, error: false, refreshFailed: true });
  });

  it("stores and reads the hint per address in this tab", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    expect(storedRoles(A)).toBeNull();
    storeRoles(A, { leader: true, admin: true });
    expect(store.get(`sigmax.roles.${A}`)).toBe('{"leader":true,"admin":true}');
    expect(storedRoles(A)).toEqual({ leader: true, admin: true });
    store.set(`sigmax.roles.${A}`, "not json");
    expect(storedRoles(A)).toBeNull();
  });

  it("reads no hint when storage is unavailable", () => {
    vi.stubGlobal("sessionStorage", undefined);
    expect(storedRoles(A)).toBeNull();
    expect(() => storeRoles(A, LEADER)).not.toThrow();
  });
});

describe("relay approval routes", () => {
  const fetchMock = vi.fn();
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("reads roles, and treats a missing route as an error, not as no role", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValueOnce(answer(200, { address: LEADER, leader: true, admin: false }));
    expect(await relay.roles(LEADER)).toEqual({ address: LEADER, leader: true, admin: false });
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(new RegExp(`/roles/${LEADER}$`));

    fetchMock.mockResolvedValueOnce(answer(404, { error: "not found" }));
    await expect(relay.roles(LEADER)).rejects.toMatchObject({ status: 404 });

    fetchMock.mockResolvedValueOnce(answer(500, { error: "boom" }));
    await expect(relay.roles(LEADER)).rejects.toBeInstanceOf(RelayError);
  });

  it("reads no application as null and sends the session on approval routes", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValueOnce(answer(200, null));
    expect(await relay.application(LEADER, { token: "t" })).toBeNull();
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/applications/${LEADER}$`));
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer t");

    fetchMock.mockResolvedValueOnce(answer(200, { approved: [LEADER] }));
    expect(await relay.decideLeader(LEADER, "approve", { token: "t" })).toEqual({ approved: [LEADER] });
    const [durl, dinit] = fetchMock.mock.calls[1]! as [string, RequestInit];
    expect(durl).toMatch(new RegExp(`/admin/leaders/${LEADER}$`));
    expect(dinit.method).toBe("POST");
    expect(JSON.parse(String(dinit.body))).toEqual({ action: "approve" });
  });
});
