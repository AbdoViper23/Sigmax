import { ChainError, sleep } from "@sigmax/stellar-client";
import { Address, StrKey, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { EnclaveError, type PlanResponse } from "../src/enclave.js";
import { AccountPool, shuffle, type SubmitAccount } from "../src/submission.js";
import {
  BUDGET,
  CIPHERTEXT,
  COMMITMENT,
  contractId,
  fakeChain,
  fakeEnclave,
  keepOrder,
  makeRelay,
  OTHER_LEADER,
  RELAYER,
  settle,
  USDC,
  XLM,
  type FakeChain,
  type FakeVault,
} from "./fakes.js";

const commitmentOf = (byte: number) => byte.toString(16).padStart(2, "0").repeat(32);

/** `n` vaults that follow the leader, `contractId(10)` onwards, in factory order. */
const fleet = (n: number) => Array.from({ length: n }, (_, i) => contractId(10 + i));
const vaultsOf = (addresses: string[], overrides: Record<string, FakeVault> = {}) =>
  Object.fromEntries(addresses.map((vault) => [vault, overrides[vault] ?? {}]));

/** A channel account per `n`, with a signer that leaves the transaction as it is. */
const channel = (n: number): SubmitAccount => ({ publicKey: StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n)), signer: async (x) => x });

/** The vault whose authorization a submitted swap operation carries. */
const vaultOf = (op: xdr.Operation) => {
  const { body } = op;
  if (body.type !== "invokeHostFunction") throw new Error(`not a host function call: ${body.type}`);
  const { credentials } = body.invokeHostFunctionOp.auth[0]!;
  if (credentials.type !== "sorobanCredentialsAddress") throw new Error(`not address credentials: ${credentials.type}`);
  return Address.fromScAddress(credentials.address.address).toString();
};

/** A deterministic `randomInt` (mulberry32), so a test can tell one shuffle from another. */
function seeded(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * n);
  };
}

/**
 * Make every submission take `ms` and count what is in flight, in total and per source account.
 * Returns the counters and the source each vault's last submission used.
 */
function trackSubmissions(chain: FakeChain, ms = 3) {
  const seen = { now: 0, max: 0, perSource: new Map<string, number>(), maxPerSource: 0, sourceOf: new Map<string, string>() };
  chain.submit.mockImplementation(async (source, _signer, op) => {
    seen.max = Math.max(seen.max, ++seen.now);
    const mine = (seen.perSource.get(source) ?? 0) + 1;
    seen.perSource.set(source, mine);
    seen.maxPerSource = Math.max(seen.maxPerSource, mine);
    seen.sourceOf.set(vaultOf(op), source);
    await sleep(ms);
    seen.perSource.set(source, seen.perSource.get(source)! - 1);
    seen.now--;
    return { hash: `tx-${vaultOf(op).slice(0, 6)}` };
  });
  return seen;
}

const authorized = (enclave: ReturnType<typeof fakeEnclave>) => enclave.authorize.mock.calls.map(([input]) => input.vault);

describe("plan", () => {
  it("plans once, with exactly the followers left after the support filter and the signal-used check", async () => {
    const [a, other, rogue, used, e] = fleet(5) as [string, string, string, string, string];
    const chain = fakeChain({
      vaults: vaultsOf([a, other, rogue, used, e], {
        [other]: { leader: OTHER_LEADER },
        [rogue]: { venues: [{ pool: contractId(200), tokens: [USDC, XLM] }] },
      }),
    });
    chain.isSignalUsed.mockImplementation(async (vault) => vault === used);
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(enclave.plan.mock.calls).toEqual([[COMMITMENT, [a, e]]]);
    expect(authorized(enclave)).toEqual([a, e]);
    expect(job.status).toBe("done");
    expect(job.results).toEqual([
      { vault: rogue, status: "skipped", reason: "no supported venue", attempts: 1, at: expect.any(Number) },
      { vault: used, status: "skipped", reason: "vault already traded this signal", attempts: 1, at: expect.any(Number) },
      expect.objectContaining({ vault: a, status: "submitted", order: 0 }),
      expect.objectContaining({ vault: e, status: "submitted", order: 1 }),
    ]);
    expect(job.fanOut).toEqual({ planned: true, budgets: [BUDGET], planSkips: {}, maxInFlight: 1 });
  });

  it("plans a re-run only for the vaults that have not traded the signal", async () => {
    const [ok, broken] = fleet(2) as [string, string];
    const chain = fakeChain({ vaults: vaultsOf([ok, broken]) });
    const enclave = fakeEnclave();
    let failing = true;
    chain.submit.mockImplementation(async (_source, _signer, op) => {
      if (failing && vaultOf(op) === broken) throw new ChainError("simulation failed", "trapped");
      return { hash: "tx-ok" };
    });
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("partial");
    failing = false;
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("done");

    expect(enclave.plan.mock.calls).toEqual([
      [COMMITMENT, [ok, broken]],
      [COMMITMENT, [broken]],
    ]);
  });

  it("asks in requests of at most 200 vaults, and not at all when no vault is left", async () => {
    const vaults = fleet(250);
    const chain = fakeChain({ vaults: vaultsOf(vaults) });
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave, { readConcurrency: 16 });

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(enclave.plan.mock.calls.map(([, chunk]) => chunk)).toEqual([vaults.slice(0, 200), vaults.slice(200)]);
    expect(job.fanOut?.budgets).toEqual([BUDGET, BUDGET]);
    expect(job.results.filter((r) => r.status === "submitted")).toHaveLength(250);

    chain.isSignalUsed.mockResolvedValue(true);
    const next = commitmentOf(0xcd);
    relay.accept(next, CIPHERTEXT);
    const none = await settle(relay, next);
    expect(none.status).toBe("done");
    expect(none.fanOut).toBeUndefined();
    expect(enclave.plan).toHaveBeenCalledTimes(2);
  });

  it("records the enclave's skips, fails a vault it did not answer for, and authorizes only allocated vaults", async () => {
    const [kept, small, band, unanswered] = fleet(4) as [string, string, string, string];
    const chain = fakeChain({ vaults: vaultsOf([kept, small, band, unanswered]) });
    const enclave = fakeEnclave();
    enclave.plan.mockResolvedValue({
      allocations: [
        { vault: kept, amount_in: "250" },
        { vault: small, skipped: "allocation below the minimum trade" },
        { vault: band, skipped: "pool price is outside the vault's oracle band" },
      ],
      budget: { [contractId(99)]: "250" },
    } satisfies PlanResponse);
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(authorized(enclave)).toEqual([kept]);
    expect(job.status).toBe("partial");
    expect(job.results).toEqual([
      { vault: small, status: "skipped", reason: "allocation below the minimum trade", attempts: 1, at: expect.any(Number) },
      { vault: band, status: "skipped", reason: "pool price is outside the vault's oracle band", attempts: 1, at: expect.any(Number) },
      { vault: unanswered, status: "failed", reason: "enclave /plan returned no allocation for this vault", attempts: 1, at: expect.any(Number) },
      expect.objectContaining({ vault: kept, status: "submitted", order: 0 }),
    ]);
    expect(job.fanOut).toEqual({
      planned: true,
      budgets: [{ [contractId(99)]: "250" }],
      planSkips: { "allocation below the minimum trade": 1, "pool price is outside the vault's oracle band": 1 },
      maxInFlight: 1,
    });
  });

  it("falls back to authorizing every vault in turn, in factory order and one at a time, when /plan fails", async () => {
    const vaults = fleet(6);
    const chain = fakeChain({ vaults: vaultsOf(vaults) });
    const seen = trackSubmissions(chain);
    const enclave = fakeEnclave();
    enclave.plan.mockRejectedValue(new EnclaveError(502, "chain read failed: timeout"));
    const log: string[] = [];
    const relay = makeRelay(chain, enclave, {
      channels: [channel(1), channel(2), channel(3)],
      randomInt: seeded(7),
      log: (line) => log.push(line),
    });

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(authorized(enclave)).toEqual(vaults);
    expect(job.results.map((r) => [r.vault, r.order])).toEqual(vaults.map((vault, i) => [vault, i]));
    expect(seen.max).toBe(1);
    expect(job.fanOut).toEqual({ planned: false, planError: "enclave 502: chain read failed: timeout", budgets: [], planSkips: {}, maxInFlight: 1 });
    expect(log).toContainEqual(expect.stringMatching(/\/plan failed \(enclave 502: chain read failed: timeout\); authorizing every vault in turn/));
    // Asked `signalAttempts` times (default 5) before falling back.
    expect(enclave.plan).toHaveBeenCalledTimes(5);
  });

  it("asks /plan again after a 502 or a 503 before it falls back", async () => {
    const enclave = fakeEnclave();
    enclave.plan
      .mockRejectedValueOnce(new EnclaveError(502, "chain read failed: timeout"))
      .mockRejectedValueOnce(new EnclaveError(503, "busy; retry"));
    const relay = makeRelay(fakeChain(), enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);
    expect(job).toMatchObject({ status: "done", fanOut: { planned: true } });
    expect(enclave.plan).toHaveBeenCalledTimes(3);

    // A refusal of another kind falls back at once.
    const refusing = fakeEnclave();
    refusing.plan.mockRejectedValue(new EnclaveError(400, "unknown field"));
    const fallback = makeRelay(fakeChain(), refusing);
    fallback.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(fallback)).fanOut).toMatchObject({ planned: false, planError: "enclave 400: unknown field" });
    expect(refusing.plan).toHaveBeenCalledTimes(1);
  });

  it("hands the signal over again when /plan answers 404, and falls back if the enclave still does not plan it", async () => {
    const enclave = fakeEnclave();
    enclave.plan.mockRejectedValueOnce(new EnclaveError(404, "unknown signal"));
    const relay = makeRelay(fakeChain(), enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).fanOut?.planned).toBe(true);
    expect(enclave.submitSignal).toHaveBeenCalledTimes(2);
    expect(enclave.plan).toHaveBeenCalledTimes(2);

    // An enclave without the route answers 404 every time.
    const old = fakeEnclave();
    old.plan.mockRejectedValue(new EnclaveError(404, "not found"));
    const fallback = makeRelay(fakeChain(), old);
    fallback.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(fallback);
    expect(job).toMatchObject({ status: "done", fanOut: { planned: false, planError: "enclave 404: not found" } });
    expect(job.results).toEqual([expect.objectContaining({ status: "submitted" })]);
  });

  it("fails the job when /plan refuses the API token", async () => {
    const enclave = fakeEnclave();
    enclave.plan.mockRejectedValue(new EnclaveError(401, "unauthorized (the relay's ENCLAVE_API_TOKEN is not the enclave's)"));
    const relay = makeRelay(fakeChain(), enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "failed", error: expect.stringMatching(/401: unauthorized/) });
    expect(enclave.authorize).not.toHaveBeenCalled();
  });
});

describe("submission order", () => {
  it("shuffles with Fisher-Yates: a permutation, the identity under keepOrder, another order per seed", () => {
    const items = fleet(12);
    expect(shuffle(items, keepOrder)).toEqual(items);
    const a = shuffle(items, seeded(1));
    const b = shuffle(items, seeded(2));
    expect([...a].sort()).toEqual([...items].sort());
    expect([...b].sort()).toEqual([...items].sort());
    expect(a).not.toEqual(b);
    expect(a).not.toEqual(items);
    expect(items).toEqual(fleet(12));
  });

  it("serves each signal's allocated vaults in a fresh shuffled order, recorded per vault", async () => {
    const vaults = fleet(10);
    const chain = fakeChain({ vaults: vaultsOf(vaults) });
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave, { randomInt: seeded(42) });

    relay.accept(COMMITMENT, CIPHERTEXT);
    const first = await settle(relay);
    const firstOrder = authorized(enclave);
    enclave.authorize.mockClear();
    const next = commitmentOf(0xcd);
    relay.accept(next, CIPHERTEXT);
    const second = await settle(relay, next);
    const secondOrder = authorized(enclave);

    expect(firstOrder).toEqual(shuffle(vaults, seeded(42)));
    expect([...secondOrder].sort()).toEqual([...vaults].sort());
    expect(secondOrder).not.toEqual(firstOrder);
    for (const [job, order] of [
      [first, firstOrder],
      [second, secondOrder],
    ] as const) {
      expect(job.results.map((r) => [r.vault, r.order])).toEqual(order.map((vault, i) => [vault, i]));
    }
  });

  it("shuffles with the cryptographic RNG by default", async () => {
    const vaults = fleet(8);
    const enclave = fakeEnclave();
    const relay = makeRelay(fakeChain({ vaults: vaultsOf(vaults) }), enclave, { randomInt: undefined });
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("done");
    expect([...authorized(enclave)].sort()).toEqual([...vaults].sort());
  });
});

describe("channel accounts", () => {
  it("never hands one account to two callers at once", async () => {
    const pool = new AccountPool([channel(1), channel(2)]);
    const held = new Set<string>();
    let most = 0;
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        pool.use(async (account) => {
          expect(held.has(account.publicKey)).toBe(false);
          held.add(account.publicKey);
          most = Math.max(most, held.size);
          await sleep(1 + (i % 3));
          held.delete(account.publicKey);
        }),
      ),
    );
    expect(most).toBe(2);
    expect(() => new AccountPool([])).toThrow(/at least one account/);
  });

  it("submits from the channels, one transaction per channel, at most maxInFlight at once", async () => {
    const vaults = fleet(9);
    const channels = [channel(1), channel(2), channel(3)];
    const chain = fakeChain({ vaults: vaultsOf(vaults) });
    const seen = trackSubmissions(chain);
    const relay = makeRelay(chain, fakeEnclave(), { channels, maxInFlight: 2, randomInt: seeded(3) });

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(seen.max).toBe(2);
    expect(seen.maxPerSource).toBe(1);
    const keys = channels.map((c) => c.publicKey);
    expect(chain.submit.mock.calls.every(([source]) => keys.includes(source))).toBe(true);
    expect(chain.submit.mock.calls.some(([source]) => source === RELAYER)).toBe(false);
    for (const r of job.results) expect(r.channel).toBe(seen.sourceOf.get(r.vault));
    expect([...job.results.map((r) => r.order)].sort((x, y) => x! - y!)).toEqual(vaults.map((_, i) => i));
    expect(job.fanOut?.maxInFlight).toBe(2);
  });

  it("has one swap in flight per channel by default", async () => {
    const chain = fakeChain({ vaults: vaultsOf(fleet(9)) });
    const seen = trackSubmissions(chain);
    const relay = makeRelay(chain, fakeEnclave(), { channels: [channel(1), channel(2), channel(3)] });

    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).fanOut?.maxInFlight).toBe(3);
    expect(seen.max).toBe(3);
    expect(seen.maxPerSource).toBe(1);
  });

  it("tries a swap that missed min_out because others landed first again, with a fresh authorization", async () => {
    const vaults = fleet(4);
    const [, late] = vaults as [string, string];
    const chain = fakeChain({ vaults: vaultsOf(vaults) });
    trackSubmissions(chain);
    const track = chain.submit.getMockImplementation()!;
    let missed = false;
    chain.submit.mockImplementation(async (source, signer, op) => {
      if (!missed && vaultOf(op) === late) {
        missed = true;
        throw new ChainError("simulation failed", "HostError: Error(Contract, #2006) min out not met");
      }
      return track(source, signer, op);
    });
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave, { channels: [channel(1), channel(2)] });

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results.find((r) => r.vault === late)).toMatchObject({ status: "submitted", attempts: 2, minOut: "3500" });
    expect(authorized(enclave).filter((vault) => vault === late)).toHaveLength(2);
    const nonces = enclave.authorize.mock.calls.filter(([input]) => input.vault === late).map(([input]) => input.nonce);
    expect(nonces[0]).not.toBe(nonces[1]);
    expect(enclave.plan).toHaveBeenCalledTimes(1);
  });

  it("lets the swaps in flight finish before a 401 fails the job", async () => {
    const vaults = fleet(4);
    const chain = fakeChain({ vaults: vaultsOf(vaults) });
    const seen = trackSubmissions(chain, 20);
    const enclave = fakeEnclave();
    const authorize = enclave.authorize.getMockImplementation()!;
    enclave.authorize.mockImplementation(async (input) => {
      if (input.vault === vaults[1]) throw new EnclaveError(401, "unauthorized");
      return authorize(input);
    });
    const relay = makeRelay(chain, enclave, { channels: [channel(1), channel(2)] });

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job).toMatchObject({ status: "failed", error: "enclave 401: unauthorized" });
    expect(seen.now).toBe(0);
    const results = job.results.length;
    await sleep(30);
    expect(job.results).toHaveLength(results);
    expect(authorized(enclave)).not.toContain(vaults[2]);
    expect(authorized(enclave)).not.toContain(vaults[3]);
  });
});
