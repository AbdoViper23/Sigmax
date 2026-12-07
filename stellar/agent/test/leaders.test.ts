import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LeaderBook } from "../src/leaders.js";

const ADMIN = Keypair.random().publicKey();
const SEEDED = Keypair.random().publicKey();
const ALICE = Keypair.random().publicKey();
const BOB = Keypair.random().publicKey();
const DAY = 24 * 3_600_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");

const GOOD = { name: "Alice", contact: "https://x.com/alice", style: "Swing trades on XLM, a few a week." };

function book(opts: { seed?: string[]; file?: string; now?: () => number; log?: (line: string) => void } = {}) {
  return new LeaderBook(opts.file, { seed: opts.seed, admin: ADMIN, now: opts.now ?? (() => T0), log: opts.log ?? (() => {}) });
}

const dirs: string[] = [];
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sigmax-leaders-"));
  dirs.push(dir);
  return join(dir, "data", "leaders-testnet.json");
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("LeaderBook: approvals", () => {
  it("starts from the seed and knows the admin by exact address", async () => {
    const b = book({ seed: [SEEDED] });
    await b.load();
    expect(b.approved()).toEqual([SEEDED]);
    expect(b.isApproved(SEEDED)).toBe(true);
    expect(b.isApproved(ALICE)).toBe(false);
    expect(b.isAdmin(ADMIN)).toBe(true);
    expect(b.isAdmin(ADMIN.toLowerCase())).toBe(false);
    expect(b.isAdmin(` ${ADMIN}`)).toBe(false);
    expect(b.isAdmin(ALICE)).toBe(false);
  });

  it("refuses an invalid seed or admin address", () => {
    expect(() => new LeaderBook(undefined, { seed: ["GNOPE"], admin: ADMIN })).toThrow(/seed/);
    expect(() => new LeaderBook(undefined, { admin: "not-an-address" })).toThrow(/admin/);
  });

  it("approve adds the address and marks its application approved", async () => {
    const b = book();
    await b.load();
    expect((await b.apply(ALICE, GOOD)).ok).toBe(true);
    const out = await b.decide(ALICE, "approve");
    expect(out).toEqual({ ok: true, value: [ALICE] });
    expect(b.isApproved(ALICE)).toBe(true);
    expect(b.applicationOf(ALICE)).toMatchObject({ status: "approved", decidedAt: new Date(T0).toISOString() });
    expect(b.list()).toEqual({ pending: [], decided: [b.applicationOf(ALICE)], approved: [ALICE] });
  });

  it("approve works without an application; reject needs a pending one", async () => {
    const b = book();
    await b.load();
    expect(await b.decide(BOB, "approve")).toEqual({ ok: true, value: [BOB] });
    expect(b.applicationOf(BOB)).toBeNull();
    expect(await b.decide(ALICE, "reject")).toMatchObject({ ok: false, status: 404 });
  });

  it("reject marks the application rejected and approves nobody", async () => {
    const b = book();
    await b.load();
    await b.apply(ALICE, GOOD);
    expect(await b.decide(ALICE, "reject")).toEqual({ ok: true, value: [] });
    expect(b.applicationOf(ALICE)).toMatchObject({ status: "rejected" });
    expect(b.isApproved(ALICE)).toBe(false);
  });

  it("remove drops the address, and its application no longer reads approved", async () => {
    const b = book({ seed: [SEEDED] });
    await b.load();
    await b.apply(ALICE, GOOD);
    await b.decide(ALICE, "approve");
    expect(await b.decide(ALICE, "remove")).toEqual({ ok: true, value: [SEEDED] });
    expect(b.isApproved(ALICE)).toBe(false);
    expect(b.applicationOf(ALICE)).toMatchObject({ status: "rejected" });
    expect(await b.decide(ALICE, "remove")).toMatchObject({ ok: false, status: 404 });
    // A seeded leader with no application can be removed too.
    expect(await b.decide(SEEDED, "remove")).toEqual({ ok: true, value: [] });
  });

  it("refuses an unknown action or an invalid address", async () => {
    const b = book();
    await b.load();
    expect(await b.decide(ALICE, "promote" as never)).toMatchObject({ ok: false, status: 400 });
    expect(await b.decide("GBAD", "approve")).toMatchObject({ ok: false, status: 400 });
  });
});

describe("LeaderBook: applications", () => {
  const fresh = async (now?: () => number) => {
    const b = book({ now });
    await b.load();
    return b;
  };

  it("stores a valid application, trimmed, as pending", async () => {
    const b = await fresh();
    const out = await b.apply(ALICE, { name: "  Alice ", contact: " https://t.me/alice ", style: " Swing. " });
    expect(out).toEqual({
      ok: true,
      value: { address: ALICE, name: "Alice", contact: "https://t.me/alice", style: "Swing.", status: "pending", createdAt: new Date(T0).toISOString(), decidedAt: null },
    });
    expect(b.applicationOf(ALICE)).toEqual(out.ok ? out.value : null);
    expect(b.list().pending).toEqual([b.applicationOf(ALICE)]);
    expect(b.applicationOf(BOB)).toBeNull();
  });

  it("accepts each allowed contact host", async () => {
    for (const contact of ["https://x.com/a", "https://twitter.com/a", "https://t.me/a"]) {
      const b = await fresh();
      expect((await b.apply(ALICE, { ...GOOD, contact })).ok).toBe(true);
    }
  });

  it.each<[string, unknown]>([
    ["a body that is not an object", null],
    ["a missing name", { ...GOOD, name: undefined }],
    ["an empty name", { ...GOOD, name: "   " }],
    ["a 61-character name", { ...GOOD, name: "a".repeat(61) }],
    ["a control character in the name", { ...GOOD, name: "Al\u0007ice" }],
    ["a newline in the style", { ...GOOD, style: "line one\nline two" }],
    ["a line separator in the name", { ...GOOD, name: `Al${String.fromCharCode(0x2028)}ice` }],
    ["a right-to-left override in the style", { ...GOOD, style: `Swing ${String.fromCharCode(0x202e)}gnaws` }],
    ...[0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0xfeff].map((c): [string, unknown] => [`U+${c.toString(16).toUpperCase()} in the name`, { ...GOOD, name: `Al${String.fromCharCode(c)}ice` }]),
    ["a name of invisible characters only", { ...GOOD, name: String.fromCharCode(0x200b, 0x2060, 0xfeff) }],
    ["a name of blank fillers only", { ...GOOD, name: String.fromCharCode(0x3164, 0x3164) }],
    ["a name of combining marks only", { ...GOOD, name: String.fromCharCode(0x034f, 0x0301) }],
    ["a lone surrogate in the name", { ...GOOD, name: `Al${String.fromCharCode(0xd800)}ice` }],
    ["a lone low surrogate in the style", { ...GOOD, style: `Swing ${String.fromCharCode(0xdc00)}` }],
    ["an empty style", { ...GOOD, style: "" }],
    ["a 281-character style", { ...GOOD, style: "s".repeat(281) }],
    ["a missing contact", { ...GOOD, contact: undefined }],
    ["a javascript: contact", { ...GOOD, contact: "javascript:alert(1)//x.com" }],
    ["an http:// contact", { ...GOOD, contact: "http://x.com/alice" }],
    ["a scheme-relative https: contact", { ...GOOD, contact: "https:x.com/alice" }],
    ["another host", { ...GOOD, contact: "https://evil.example/x.com" }],
    ["a look-alike host", { ...GOOD, contact: "https://x.com.evil.example/a" }],
    ["a subdomain of an allowed host", { ...GOOD, contact: "https://evil.x.com/a" }],
    ["a user in the contact", { ...GOOD, contact: "https://x.com@evil.example/a" }],
    ["a port in the contact", { ...GOOD, contact: "https://x.com:8443/a" }],
    ["a 201-character contact", { ...GOOD, contact: `https://x.com/${"a".repeat(201 - 14)}` }],
  ])("refuses %s with 400", async (_, body) => {
    const b = await fresh();
    const out = await b.apply(ALICE, body);
    expect(out).toMatchObject({ ok: false, status: 400 });
    expect(b.applicationOf(ALICE)).toBeNull();
  });

  it("accepts a 60-character name, a 280-character style and a 200-character contact", async () => {
    const b = await fresh();
    const contact = `https://x.com/${"a".repeat(200 - 14)}`;
    expect(contact).toHaveLength(200);
    expect((await b.apply(ALICE, { name: "n".repeat(60), contact, style: "s".repeat(280) })).ok).toBe(true);
  });

  it("accepts names in any script and with emoji", async () => {
    const b = await fresh();
    // "Ali" in Greek, then a surfer emoji (a surrogate pair).
    const name = `${String.fromCharCode(0x0391, 0x03bb, 0x03b9)} ${String.fromCodePoint(0x1f3c4)}`;
    expect(await b.apply(ALICE, { ...GOOD, name })).toMatchObject({ ok: true, value: { name } });
  });

  it("asks admit only for a valid new application, and answers 429 when it refuses", async () => {
    const b = await fresh();
    const admit = vi.fn(() => false);
    expect(await b.apply(ALICE, { ...GOOD, name: "" }, admit)).toMatchObject({ ok: false, status: 400 });
    expect(admit).not.toHaveBeenCalled();
    expect(await b.apply(ALICE, GOOD, admit)).toMatchObject({ ok: false, status: 429 });
    expect(b.applicationOf(ALICE)).toBeNull();
    admit.mockReturnValue(true);
    expect((await b.apply(ALICE, GOOD, admit)).ok).toBe(true);
    // A duplicate is refused before admit is asked, so it spends nothing.
    expect(await b.apply(ALICE, GOOD, admit)).toMatchObject({ ok: false, status: 409 });
    expect(admit).toHaveBeenCalledTimes(2);
  });

  it("forgets a rejection once its 7-day lock has passed", async () => {
    let now = T0;
    const file = await tempFile();
    const b = book({ file, now: () => now });
    await b.load();
    await b.apply(ALICE, GOOD);
    await b.apply(BOB, GOOD);
    await b.decide(ALICE, "reject");
    await b.decide(BOB, "approve");
    expect(b.list().decided.map((a) => a.address).sort()).toEqual([ALICE, BOB].sort());

    now = T0 + 7 * DAY;
    expect(b.applicationOf(ALICE)).toBeNull();
    expect(b.list().decided.map((a) => a.address)).toEqual([BOB]);
    // The next write drops it from the file too; approved applications stay.
    await b.apply(Keypair.random().publicKey(), GOOD);
    const saved = JSON.parse(await readFile(file, "utf-8")) as { applications: { address: string }[] };
    expect(saved.applications.map((a) => a.address)).not.toContain(ALICE);
    expect(saved.applications.map((a) => a.address)).toContain(BOB);
  });

  it("refuses an invalid applicant address", async () => {
    const b = await fresh();
    expect(await b.apply("GBAD", GOOD)).toMatchObject({ ok: false, status: 400 });
  });

  it("answers 409 to a second application while one is pending, and to an approved leader", async () => {
    const b = book({ seed: [SEEDED] });
    await b.load();
    expect((await b.apply(ALICE, GOOD)).ok).toBe(true);
    expect(await b.apply(ALICE, GOOD)).toMatchObject({ ok: false, status: 409 });
    expect(await b.apply(SEEDED, GOOD)).toMatchObject({ ok: false, status: 409 });
  });

  it("lets a rejected address apply again after 7 days, not before", async () => {
    let now = T0;
    const b = await fresh(() => now);
    await b.apply(ALICE, GOOD);
    await b.decide(ALICE, "reject");
    now = T0 + 7 * DAY - 1;
    expect(await b.apply(ALICE, GOOD)).toMatchObject({ ok: false, status: 409 });
    now = T0 + 7 * DAY;
    const again = await b.apply(ALICE, { ...GOOD, name: "Alice 2" });
    expect(again).toMatchObject({ ok: true, value: { status: "pending", name: "Alice 2", decidedAt: null } });
    expect(b.list().pending).toHaveLength(1);
    expect(b.list().decided).toHaveLength(0);
  });

  it("keeps at most 500 pending applications", async () => {
    const b = await fresh();
    for (let i = 0; i < 500; i++) expect((await b.apply(Keypair.random().publicKey(), GOOD)).ok).toBe(true);
    expect(await b.apply(ALICE, GOOD)).toMatchObject({ ok: false, status: 429 });
  });
});

describe("LeaderBook: the file", () => {
  it("writes the seed on first load and ignores the seed once the file exists", async () => {
    const file = await tempFile();
    const first = book({ file, seed: [SEEDED] });
    await first.load();
    expect(JSON.parse(await readFile(file, "utf-8"))).toEqual({ approved: [SEEDED], applications: [] });

    const second = book({ file, seed: [ALICE] });
    await second.load();
    expect(second.approved()).toEqual([SEEDED]);
  });

  it("round-trips approvals and applications through a new instance, mode 0600 in a 0700 directory", async () => {
    const file = await tempFile();
    const a = book({ file });
    await a.load();
    await a.apply(ALICE, GOOD);
    await a.apply(BOB, { ...GOOD, name: "Bob" });
    await a.decide(ALICE, "approve");

    const b = book({ file, seed: [SEEDED] });
    await b.load();
    expect(b.approved()).toEqual([ALICE]);
    expect(b.list()).toEqual(a.list());
    expect(b.applicationOf(BOB)).toEqual(a.applicationOf(BOB));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(file, ".."))).mode & 0o777).toBe(0o700);
  });

  it("answers 500 without a path when the file cannot be written, and changes nothing", async () => {
    const file = await tempFile();
    const log = vi.fn();
    const b = book({ file, seed: [SEEDED], log });
    await b.load();
    log.mockClear();
    const dir = join(file, "..");
    await chmod(dir, 0o500);
    try {
      const applied = await b.apply(ALICE, GOOD);
      expect(applied).toEqual({ ok: false, status: 500, error: "could not save; try again" });
      expect(await b.decide(SEEDED, "remove")).toEqual({ ok: false, status: 500, error: "could not save; try again" });
    } finally {
      await chmod(dir, 0o700);
    }
    expect(b.applicationOf(ALICE)).toBeNull();
    expect(b.approved()).toEqual([SEEDED]);
    // Nothing was logged as done, and the failure names no path.
    for (const [line] of log.mock.calls) {
      expect(String(line)).not.toMatch(/application from|remove/);
      expect(String(line)).not.toContain(dir);
    }
    expect(JSON.parse(await readFile(file, "utf-8"))).toEqual({ approved: [SEEDED], applications: [] });
    // It works again once the directory is writable.
    expect((await b.apply(ALICE, GOOD)).ok).toBe(true);
  });

  it("serializes concurrent writes", async () => {
    const file = await tempFile();
    const a = book({ file });
    await a.load();
    const keys = Array.from({ length: 20 }, () => Keypair.random().publicKey());
    await Promise.all(keys.map((k) => a.apply(k, GOOD)));
    const b = book({ file });
    await b.load();
    expect(b.list().pending.map((p) => p.address).sort()).toEqual([...keys].sort());
  });

  it("loads a corrupt file as empty plus the seed, without throwing or logging its contents", async () => {
    const file = await tempFile();
    const seeded = book({ file });
    await seeded.load();
    const secret = "Alice private contact https://t.me/secret_handle";
    await writeFile(file, `{"approved": ["${secret}"`, { mode: 0o600 });
    const log = vi.fn();
    const b = book({ file, seed: [SEEDED], log });
    await expect(b.load()).resolves.toBeUndefined();
    expect(b.approved()).toEqual([SEEDED]);
    expect(b.list().pending).toEqual([]);
    expect(log).toHaveBeenCalled();
    for (const [line] of log.mock.calls) expect(String(line)).not.toContain("secret");
    // The unreadable file is kept aside for the admin, and a good one takes its place.
    expect((await readdir(join(file, ".."))).filter((f) => f.startsWith("leaders-testnet.json.corrupt-"))).toHaveLength(1);
    expect(JSON.parse(await readFile(file, "utf-8"))).toEqual({ approved: [SEEDED], applications: [] });
  });

  it("drops malformed entries of a readable file", async () => {
    const file = await tempFile();
    const seeded = book({ file });
    await seeded.load();
    const good = { address: ALICE, ...GOOD, status: "pending", createdAt: new Date(T0).toISOString(), decidedAt: null };
    await writeFile(file, JSON.stringify({ approved: [BOB, "GBAD", 7], applications: [good, { address: "GBAD" }, null] }), { mode: 0o600 });
    const b = book({ file });
    await b.load();
    expect(b.approved()).toEqual([BOB]);
    expect(b.list().pending).toEqual([good]);
  });
});
