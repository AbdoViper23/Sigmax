import { ChainError, sleep } from "@sigmax/stellar-client";
import { nativeToScVal, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { EnclaveError } from "../src/enclave.js";
import { CIPHERTEXT_MISMATCH, LEADER_NOT_APPROVED, RelayBusyError } from "../src/relay.js";
import {
  CIPHERTEXT,
  COMMITMENT,
  contractId,
  ENCLAVE_EXPIRATION,
  fakeChain,
  fakeEnclave,
  FOLLOWER_VAULT,
  LEADER,
  makeRelay,
  OTHER_CIPHERTEXT,
  OTHER_LEADER,
  OTHER_VAULT,
  POOL,
  RECORD,
  recordFor,
  RELAYER,
  settle,
  USDC,
  XLM,
  type FakeVault,
} from "./fakes.js";

const hexOf = (commitment: Uint8Array) => Buffer.from(commitment).toString("hex");
const commitmentOf = (byte: number) => byte.toString(16).padStart(2, "0").repeat(32);
/** The signature expiration ledger of the vault's auth entry in a submitted swap operation. */
const expirationOf = (op: xdr.Operation) => {
  const { body } = op;
  if (body.type !== "invokeHostFunction") throw new Error(`not a host function call: ${body.type}`);
  const { credentials } = body.invokeHostFunctionOp.auth[0]!;
  if (credentials.type !== "sorobanCredentialsAddress") throw new Error(`not address credentials: ${credentials.type}`);
  return credentials.address.signatureExpirationLedger;
};

describe("relay", () => {
  it("waits for the commitment, then executes only vaults that follow the leader", async () => {
    const chain = fakeChain({ commitAfterPolls: 2 });
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);

    expect(relay.accept(COMMITMENT, CIPHERTEXT).status).toBe("waiting-for-commit");
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.leader).toBe(LEADER);
    expect(chain.signalRecord).toHaveBeenCalledTimes(3);
    expect(enclave.submitSignal.mock.calls).toEqual([[COMMITMENT, CIPHERTEXT]]);
    expect(enclave.authorize).toHaveBeenCalledTimes(1);
    expect(job.results).toEqual([expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted", amountIn: "500", attempts: 1 })]);
    expect(chain.submit).toHaveBeenCalledTimes(1);
  });

  it("records the pool's output and the ledger of a submitted swap", async () => {
    const chain = fakeChain();
    // The pool's `swap` returns the amount out as a u128.
    chain.submit.mockResolvedValueOnce({ hash: "tx-fill", returnValue: nativeToScVal(3_612n, { type: "u128" }), ledger: 503 });
    const relay = makeRelay(chain, fakeEnclave());

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.results).toEqual([
      expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted", tx: "tx-fill", amountIn: "500", minOut: "3500", amountOut: "3612", ledger: 503 }),
    ]);
  });

  it("leaves amountOut unset when the transaction returned no value", async () => {
    const chain = fakeChain();
    chain.submit.mockResolvedValueOnce({ hash: "tx-novalue", ledger: 504 });
    const relay = makeRelay(chain, fakeEnclave());

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.results[0]).toMatchObject({ status: "submitted", tx: "tx-novalue", ledger: 504 });
    expect(job.results[0]!.amountOut).toBeUndefined();
  });

  it("tells the enclave only the commitment, the vault and its own nonce", async () => {
    const chain = fakeChain();
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    await settle(relay);

    expect(enclave.authorize.mock.calls).toEqual([[{ commitment: COMMITMENT, vault: FOLLOWER_VAULT, nonce: expect.any(BigInt) }]]);
    expect(Object.keys(enclave.authorize.mock.calls[0]![0]).sort()).toEqual(["commitment", "nonce", "vault"]);
  });

  it("builds the auth entry with the signature expiration ledger the enclave chose", async () => {
    const chain = fakeChain();
    const relay = makeRelay(chain, fakeEnclave());
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("done");

    expect(chain.submit).toHaveBeenCalledTimes(1);
    expect(expirationOf(chain.submit.mock.calls[0]![2])).toBe(ENCLAVE_EXPIRATION);
  });

  it("refuses an expiration ledger more than 30 ledgers past its own latest ledger", async () => {
    // The fake chain's latest ledger is 500.
    const atLimit = fakeChain();
    const relay = makeRelay(atLimit, fakeEnclave({ expiration: 530 }));
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("done");
    expect(expirationOf(atLimit.submit.mock.calls[0]![2])).toBe(530);

    const beyond = fakeChain();
    const refused = makeRelay(beyond, fakeEnclave({ expiration: 531 }));
    refused.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(refused);
    expect(job.status).toBe("partial");
    expect(job.results[0]).toEqual(
      expect.objectContaining({ status: "failed", attempts: 3, reason: expect.stringMatching(/expiration ledger 531.*at most 530/) }),
    );
    expect(beyond.submit).not.toHaveBeenCalled();
  });

  it("refuses to submit when the enclave signed a different payload", async () => {
    const chain = fakeChain();
    const relay = makeRelay(chain, fakeEnclave({ sign: () => "00".repeat(32) }));

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("partial");
    expect(job.results[0]).toEqual(expect.objectContaining({ status: "failed", reason: expect.stringMatching(/different payload/) }));
    expect(chain.submit).not.toHaveBeenCalled();
  });

  it("fails the job if the commitment never lands", async () => {
    const relay = makeRelay(fakeChain({ commitAfterPolls: 1_000 }), fakeEnclave(), { commitTimeoutMs: 20 });
    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/never appeared/);
  });

  it("validates input and de-duplicates by commitment", async () => {
    const relay = makeRelay(fakeChain({ commitAfterPolls: 1_000 }), fakeEnclave(), { commitTimeoutMs: 1 });
    expect(() => relay.accept("abc", CIPHERTEXT)).toThrow(/commitment/);
    expect(() => relay.accept(COMMITMENT, "zz")).toThrow(/ciphertext/);
    expect(relay.accept(COMMITMENT, CIPHERTEXT)).toBe(relay.accept(`0x${COMMITMENT.toUpperCase()}`, CIPHERTEXT));
    expect(relay.list()).toHaveLength(1);
    await settle(relay);
  });
});

describe("pending pool", () => {
  const NEVER = [commitmentOf(0xa0), commitmentOf(0xa1), commitmentOf(0xa2)];
  const REAL = commitmentOf(0xbb);

  it("does not let commitments that never land delay a committed signal", async () => {
    const chain = fakeChain();
    chain.signalRecord.mockImplementation(async (c) => (hexOf(c) === REAL ? RECORD : null));
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave, { commitTimeoutMs: 600, pollIntervalMs: 5 });

    for (const c of NEVER) relay.accept(c, CIPHERTEXT);
    relay.accept(REAL, CIPHERTEXT);
    const job = await settle(relay, REAL);

    expect(job.status).toBe("done");
    expect(NEVER.map((c) => relay.get(c)!.status)).toEqual(["waiting-for-commit", "waiting-for-commit", "waiting-for-commit"]);
    expect(enclave.submitSignal.mock.calls).toEqual([[REAL, CIPHERTEXT]]);

    // The others run into their own deadline.
    for (const c of NEVER) expect((await settle(relay, c)).error).toMatch(/never appeared/);
  });

  it("stops its timer once nothing is pending", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      // 7 ms is a delay nothing else in this test asks for, so it marks the poller's own timers.
      const scheduled = () => timers.mock.calls.filter(([, delay]) => delay === 7).length;
      const relay = makeRelay(fakeChain({ commitAfterPolls: 3 }), fakeEnclave(), { pollIntervalMs: 7 });
      relay.accept(COMMITMENT, CIPHERTEXT);
      await settle(relay);

      expect(scheduled()).toBe(3);
      await sleep(40);
      expect(scheduled()).toBe(3);
    } finally {
      timers.mockRestore();
    }
  });

  it("refuses a post beyond maxPending, and a signal past its deadline frees its slot and its ciphertext", async () => {
    const [first, second, third] = NEVER as [string, string, string];
    const chain = fakeChain();
    chain.signalRecord.mockImplementation(async () => null);
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave, { maxPending: 2, commitTimeoutMs: 40, pollIntervalMs: 5 });

    relay.accept(first, CIPHERTEXT);
    relay.accept(second, CIPHERTEXT);
    expect(() => relay.accept(third, CIPHERTEXT)).toThrow(RelayBusyError);
    expect(relay.get(third)).toBeUndefined();
    // A signal that already waits is returned, not counted again.
    expect(relay.accept(first, CIPHERTEXT).status).toBe("waiting-for-commit");

    expect((await settle(relay, first)).error).toMatch(/never appeared/);
    await settle(relay, second);

    // `first` turns out to be committed with OTHER_CIPHERTEXT.
    chain.signalRecord.mockImplementation(async (c) => (hexOf(c) === first ? recordFor(OTHER_CIPHERTEXT) : RECORD));
    relay.accept(third, CIPHERTEXT);
    expect((await settle(relay, third)).status).toBe("done");

    // The failed job kept no ciphertext: it runs again with the one posted now.
    relay.accept(first, OTHER_CIPHERTEXT);
    expect((await settle(relay, first)).status).toBe("done");
    expect(enclave.submitSignal).toHaveBeenCalledWith(first, OTHER_CIPHERTEXT);
    expect(enclave.submitSignal.mock.calls.filter(([c]) => c === first)).toHaveLength(1);
  });

  it("runs a signal whose ciphertext is the one the leader committed", async () => {
    const enclave = fakeEnclave();
    const relay = makeRelay(fakeChain(), enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("done");
    expect(enclave.submitSignal.mock.calls).toEqual([[COMMITMENT, CIPHERTEXT]]);
  });

  it("fails a committed signal of a leader Sigmax has not approved, without asking the enclave", async () => {
    const chain = fakeChain();
    const enclave = fakeEnclave();
    const isApprovedLeader = vi.fn((_leader: string) => false);
    const relay = makeRelay(chain, enclave, { isApprovedLeader });

    relay.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "failed", error: LEADER_NOT_APPROVED, leader: LEADER, results: [] });
    expect(isApprovedLeader).toHaveBeenCalledWith(LEADER);
    expect(enclave.submitSignal).not.toHaveBeenCalled();
    expect(enclave.authorize).not.toHaveBeenCalled();
    expect(chain.vaultState).not.toHaveBeenCalled();
    expect(chain.submit).not.toHaveBeenCalled();
  });

  it("fails a queued signal whose leader is removed before its run starts, and finishes the one under way", async () => {
    const approved = new Set([LEADER]);
    const chain = fakeChain();
    const enclave = fakeEnclave();
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    const signed = enclave.authorize.getMockImplementation()!;
    enclave.authorize.mockImplementationOnce(async (input) => {
      await gate;
      return signed(input);
    });
    const relay = makeRelay(chain, enclave, { isApprovedLeader: (leader) => approved.has(leader) });
    const second = commitmentOf(0xce);

    relay.accept(COMMITMENT, CIPHERTEXT);
    relay.accept(second, CIPHERTEXT);
    await vi.waitFor(
      () => {
        expect(enclave.authorize).toHaveBeenCalledTimes(1);
        expect(relay.get(second)!.status).toBe("executing");
      },
      { timeout: 5_000, interval: 5 },
    );
    approved.delete(LEADER);
    release();

    expect(await settle(relay)).toMatchObject({ status: "done", results: [expect.objectContaining({ status: "submitted" })] });
    expect(await settle(relay, second)).toMatchObject({ status: "failed", error: LEADER_NOT_APPROVED, results: [] });
    expect(enclave.submitSignal.mock.calls).toEqual([[COMMITMENT, CIPHERTEXT]]);
    expect(chain.submit).toHaveBeenCalledTimes(1);
  });

  it("runs a refused signal once its leader is approved and the leader posts it again", async () => {
    const approved = new Set<string>();
    const enclave = fakeEnclave();
    const relay = makeRelay(fakeChain(), enclave, { isApprovedLeader: (leader) => approved.has(leader) });
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "failed", error: LEADER_NOT_APPROVED });

    approved.add(LEADER);
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "done", results: [expect.objectContaining({ status: "submitted" })] });
    expect(enclave.submitSignal.mock.calls).toEqual([[COMMITMENT, CIPHERTEXT]]);
  });

  it("runs an approved leader's signal as before", async () => {
    const enclave = fakeEnclave();
    const relay = makeRelay(fakeChain(), enclave, { isApprovedLeader: (leader) => leader === LEADER });
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "done", leader: LEADER });
    expect(enclave.submitSignal.mock.calls).toEqual([[COMMITMENT, CIPHERTEXT]]);
    expect(enclave.authorize).toHaveBeenCalledTimes(1);
  });

  it("finishes a run already handed to the enclave when its leader is removed, and refuses the leader's next signal", async () => {
    const approved = new Set([LEADER]);
    const chain = fakeChain();
    const enclave = fakeEnclave();
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    const signed = enclave.authorize.getMockImplementation()!;
    enclave.authorize.mockImplementationOnce(async (input) => {
      await gate;
      return signed(input);
    });
    const relay = makeRelay(chain, enclave, { isApprovedLeader: (leader) => approved.has(leader) });

    relay.accept(COMMITMENT, CIPHERTEXT);
    await vi.waitFor(() => expect(enclave.authorize).toHaveBeenCalledTimes(1), { timeout: 5_000, interval: 5 });
    approved.delete(LEADER);
    release();
    expect(await settle(relay)).toMatchObject({ status: "done", results: [expect.objectContaining({ status: "submitted" })] });

    const next = commitmentOf(0xcd);
    relay.accept(next, CIPHERTEXT);
    expect(await settle(relay, next)).toMatchObject({ status: "failed", error: LEADER_NOT_APPROVED, results: [] });
    expect(enclave.submitSignal).toHaveBeenCalledTimes(1);
    expect(chain.submit).toHaveBeenCalledTimes(1);
  });

  it("drops a ciphertext the leader did not commit, frees its slot, and runs the right one when it is posted", async () => {
    const chain = fakeChain();
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave, { maxPending: 1 });

    relay.accept(COMMITMENT, OTHER_CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "failed", error: CIPHERTEXT_MISMATCH, results: [] });
    expect(enclave.submitSignal).not.toHaveBeenCalled();
    expect(chain.vaultState).not.toHaveBeenCalled();

    // The record is known now: the same junk is refused at once and never takes a slot.
    expect(() => relay.accept(COMMITMENT, OTHER_CIPHERTEXT)).toThrow(CIPHERTEXT_MISMATCH);
    expect(relay.get(COMMITMENT)!.status).toBe("failed");

    // Its slot is free, and the leader's own ciphertext runs.
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("done");
    expect(enclave.submitSignal.mock.calls).toEqual([[COMMITMENT, CIPHERTEXT]]);
  });

  it("keeps a commitment waiting through dropped connections, and one bad lookup does not stop the others", async () => {
    const [flaky, broken] = NEVER as [string, string, string];
    const chain = fakeChain();
    let drops = 2;
    chain.signalRecord.mockImplementation(async (c) => {
      if (hexOf(c) === flaky && drops-- > 0) throw new TypeError("fetch failed");
      if (hexOf(c) === broken) throw new ChainError("get failed", "HostError");
      return RECORD;
    });
    const relay = makeRelay(chain, fakeEnclave());

    relay.accept(broken, CIPHERTEXT);
    relay.accept(flaky, CIPHERTEXT);
    relay.accept(REAL, CIPHERTEXT);

    expect((await settle(relay, REAL)).status).toBe("done");
    expect((await settle(relay, flaky)).status).toBe("done");
    expect(await settle(relay, broken)).toMatchObject({ status: "failed", error: expect.stringMatching(/HostError/) });
  });

  it("forgets finished jobs after the retention time", async () => {
    const relay = makeRelay(fakeChain(), fakeEnclave(), { retentionMs: 30 });
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).finishedAt).toBeTypeOf("number");

    await sleep(40);
    relay.accept(REAL, CIPHERTEXT);
    expect(relay.get(COMMITMENT)).toBeUndefined();
    expect(relay.list().map((j) => j.commitment)).toEqual([REAL]);
    await settle(relay, REAL);
  });
});

describe("fan-out", () => {
  it("reads full state only for the vaults that follow the leader", async () => {
    const vaults: Record<string, FakeVault> = {};
    for (let i = 0; i < 200; i++) vaults[contractId(10 + i)] = { leader: OTHER_LEADER };
    const followers = [contractId(10 + 7), contractId(10 + 155)];
    for (const vault of followers) vaults[vault] = {};
    const chain = fakeChain({ vaults });
    const relay = makeRelay(chain, fakeEnclave());

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results.map((r) => r.vault)).toEqual(followers);
    expect(chain.vaultState.mock.calls.map(([vault]) => vault).sort()).toEqual([...followers].sort());
    expect(chain.isSignalUsed).toHaveBeenCalledTimes(2);
    expect(chain.vaultPolicy).toHaveBeenCalledTimes(200);
    expect(chain.vaultPage.mock.calls).toEqual([
      [0, 50],
      [50, 50],
      [100, 50],
      [150, 50],
    ]);

    // The next signal finds every vault indexed: it reads the factory's count and nothing else.
    const next = commitmentOf(0xcd);
    relay.accept(next, CIPHERTEXT);
    expect((await settle(relay, next)).results).toHaveLength(2);
    expect(chain.vaultCount).toHaveBeenCalledTimes(2);
    expect(chain.vaultPage).toHaveBeenCalledTimes(4);
    expect(chain.vaultPolicy).toHaveBeenCalledTimes(200);
    expect(chain.vaultState).toHaveBeenCalledTimes(4);
  });

  it("drops a vault whose leader changed after it was indexed", async () => {
    const chain = fakeChain();
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    await settle(relay);

    chain.vaults[FOLLOWER_VAULT] = { leader: OTHER_LEADER };
    const next = commitmentOf(0xcd);
    relay.accept(next, CIPHERTEXT);
    const job = await settle(relay, next);

    expect(job).toMatchObject({ status: "done", results: [] });
    expect(chain.vaultState).toHaveBeenCalledTimes(2);
    expect(enclave.authorize).toHaveBeenCalledTimes(1);
  });

  it("skips a vault that lists only unknown pools and never asks the enclave about it", async () => {
    const rogue = contractId(200);
    const chain = fakeChain({
      vaults: {
        [FOLLOWER_VAULT]: { venues: [{ pool: rogue, tokens: [USDC, XLM] }] },
        // The deployed pool, but with its tokens in another order than the deployment file lists.
        [OTHER_VAULT]: { venues: [{ pool: POOL, tokens: [XLM, USDC] }] },
      },
    });
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results).toEqual([
      expect.objectContaining({ vault: FOLLOWER_VAULT, status: "skipped", reason: "no supported venue" }),
      expect.objectContaining({ vault: OTHER_VAULT, status: "skipped", reason: "no supported venue" }),
    ]);
    expect(enclave.authorize).not.toHaveBeenCalled();
    expect(chain.submit).not.toHaveBeenCalled();
  });

  it("serves a vault that lists a supported pool beside unknown ones; the enclave picks the pool", async () => {
    const rogue = contractId(200);
    const venues = [
      { pool: rogue, tokens: [USDC, XLM] },
      { pool: POOL, tokens: [USDC, XLM] },
    ];
    const chain = fakeChain({ vaults: { [FOLLOWER_VAULT]: { venues } } });
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.results).toEqual([expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted" })]);
    expect(enclave.authorize.mock.calls[0]![0]).toEqual({ commitment: COMMITMENT, vault: FOLLOWER_VAULT, nonce: expect.any(BigInt) });
  });

  it("skips a vault that already traded the signal without asking the enclave", async () => {
    const chain = fakeChain();
    chain.isSignalUsed.mockResolvedValue(true);
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job).toMatchObject({ status: "done" });
    expect(job.results).toEqual([{ vault: FOLLOWER_VAULT, status: "skipped", reason: "vault already traded this signal", attempts: 1, at: expect.any(Number) }]);
    expect(enclave.authorize).not.toHaveBeenCalled();
    expect(chain.submit).not.toHaveBeenCalled();
  });

  it("skips a vault bound to other registries, another oracle, an unlisted asset or an unlisted funding asset", async () => {
    const strangerOracle = contractId(201);
    const chain = fakeChain({
      vaults: {
        [contractId(11)]: { config: { signalRegistry: contractId(202) } },
        [contractId(12)]: { config: { enclaveRegistry: contractId(203) } },
        [contractId(13)]: { config: { oracle: strangerOracle } },
        [contractId(14)]: {
          assets: [
            { token: contractId(204), symbol: "USDC", decimals: 7 },
            { token: XLM, symbol: "XLM", decimals: 7 },
          ],
        },
        [contractId(15)]: {
          assets: [
            { token: USDC, symbol: "USDC", decimals: 7 },
            { token: XLM, symbol: "XLM", decimals: 9 },
          ],
        },
        [contractId(16)]: {
          assets: [
            { token: USDC, symbol: "USDC", decimals: 7 },
            { token: XLM, symbol: "toString", decimals: 7 },
          ],
        },
        [contractId(17)]: { fundingAsset: contractId(205) },
      },
    });
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results.map((r) => [r.status, r.reason])).toEqual([
      ["skipped", "vault is bound to other registries"],
      ["skipped", "vault is bound to other registries"],
      ["skipped", "vault is bound to another oracle"],
      ["skipped", "asset USDC is not supported"],
      ["skipped", "asset XLM is not supported"],
      ["skipped", "asset toString is not supported"],
      ["skipped", "funding asset is not supported"],
    ]);
    expect(enclave.authorize).not.toHaveBeenCalled();
  });

  it("trades a vault on the second attempt when its first submission fails", async () => {
    const chain = fakeChain();
    chain.submit.mockRejectedValueOnce(new ChainError("simulation failed", "min out not met"));
    const enclave = fakeEnclave();
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results).toEqual([expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted", attempts: 2 })]);
    // The second attempt read the vault again and got a fresh authorization.
    expect(chain.vaultState).toHaveBeenCalledTimes(2);
    expect(chain.isSignalUsed).toHaveBeenCalledTimes(2);
    expect(enclave.authorize).toHaveBeenCalledTimes(2);
    expect(enclave.authorize.mock.calls[0]![0].nonce).not.toBe(enclave.authorize.mock.calls[1]![0].nonce);
  });

  it("does not try a skipped vault again", async () => {
    const chain = fakeChain();
    const enclave = fakeEnclave();
    enclave.authorize.mockResolvedValue({ status: "skipped", reason: "signal already used" });
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results).toEqual([{ vault: FOLLOWER_VAULT, status: "skipped", reason: "signal already used", attempts: 1, order: 0, at: expect.any(Number) }]);
    expect(enclave.authorize).toHaveBeenCalledTimes(1);
  });

  it("leaves the job partial when a vault keeps failing, and a re-post retries only that vault", async () => {
    const chain = fakeChain({ vaults: { [FOLLOWER_VAULT]: {}, [OTHER_VAULT]: {} } });
    const enclave = fakeEnclave();
    // Submissions for OTHER_VAULT fail while `broken` is set.
    let broken = true;
    chain.submit.mockImplementation(async () => {
      if (broken && enclave.authorize.mock.lastCall![0].vault === OTHER_VAULT) throw new ChainError("simulation failed", "trapped");
      return { hash: "tx-ok" };
    });
    const relay = makeRelay(chain, enclave);

    const posted = relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("partial");
    expect(job.error).toBeUndefined();
    expect(job.results).toEqual([
      expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted", attempts: 1 }),
      expect.objectContaining({ vault: OTHER_VAULT, status: "failed", attempts: 3, reason: expect.stringMatching(/trapped/) }),
    ]);
    expect(chain.submit).toHaveBeenCalledTimes(4);

    broken = false;
    chain.vaultState.mockClear();
    enclave.authorize.mockClear();
    expect(relay.accept(COMMITMENT, OTHER_CIPHERTEXT)).toBe(posted);
    const again = await settle(relay);

    expect(again.status).toBe("done");
    expect(again.results).toEqual([
      expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted", attempts: 1 }),
      expect.objectContaining({ vault: OTHER_VAULT, status: "submitted", attempts: 1 }),
    ]);
    expect(chain.vaultState.mock.calls).toEqual([[OTHER_VAULT]]);
    expect(enclave.authorize).toHaveBeenCalledTimes(1);
    // A partial job re-runs with the ciphertext the enclave accepted, not the one posted later.
    expect(enclave.submitSignal.mock.calls.map(([, ciphertext]) => ciphertext)).toEqual([CIPHERTEXT, CIPHERTEXT]);
  });

  it("submits the signal again when the enclave no longer knows it", async () => {
    const chain = fakeChain();
    const enclave = fakeEnclave();
    enclave.authorize.mockRejectedValueOnce(new EnclaveError(404, "unknown signal"));
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results).toEqual([expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted", attempts: 1 })]);
    expect(enclave.submitSignal.mock.calls).toEqual([
      [COMMITMENT, CIPHERTEXT],
      [COMMITMENT, CIPHERTEXT],
    ]);
    expect(enclave.authorize).toHaveBeenCalledTimes(2);
    // Both requests describe the same authorization: nothing was signed the first time.
    expect(enclave.authorize.mock.calls[0]![0]).toBe(enclave.authorize.mock.calls[1]![0]);
  });

  it("counts a chain read the enclave could not make (502) as a failed attempt and tries the vault again", async () => {
    const chain = fakeChain();
    const enclave = fakeEnclave();
    enclave.authorize.mockRejectedValueOnce(new EnclaveError(502, "chain read failed: timeout"));
    const relay = makeRelay(chain, enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results).toEqual([expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted", attempts: 2 })]);
    expect(enclave.authorize).toHaveBeenCalledTimes(2);
    expect(chain.vaultState).toHaveBeenCalledTimes(2);

    // A vault the enclave can never read fails after its attempts; the job is partial.
    const down = fakeEnclave();
    down.authorize.mockRejectedValue(new EnclaveError(502, "chain read failed: timeout"));
    const second = makeRelay(fakeChain(), down);
    second.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(second)).toMatchObject({
      status: "partial",
      results: [{ vault: FOLLOWER_VAULT, status: "failed", attempts: 3, reason: "enclave 502: chain read failed: timeout" }],
    });
  });

  it("hands the signal over again while the enclave's RPC has not seen the commit (409)", async () => {
    const enclave = fakeEnclave();
    const early = new EnclaveError(409, "commitment is not on-chain yet");
    enclave.submitSignal.mockRejectedValueOnce(early).mockRejectedValueOnce(early);
    const relay = makeRelay(fakeChain(), enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.status).toBe("done");
    expect(job.results).toEqual([expect.objectContaining({ vault: FOLLOWER_VAULT, status: "submitted" })]);
    expect(enclave.submitSignal).toHaveBeenCalledTimes(3);
  });

  it("hands the signal over again when the enclave could not read the chain (502)", async () => {
    const enclave = fakeEnclave();
    enclave.submitSignal.mockRejectedValueOnce(new EnclaveError(502, "chain read failed: timeout"));
    const relay = makeRelay(fakeChain(), enclave);

    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("done");
    expect(enclave.submitSignal).toHaveBeenCalledTimes(2);
  });

  it("fails the job when the enclave never sees the commit, after `signalAttempts` tries", async () => {
    const enclave = fakeEnclave();
    enclave.submitSignal.mockRejectedValue(new EnclaveError(409, "commitment is not on-chain yet"));

    const relay = makeRelay(fakeChain(), enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "failed", results: [], error: "enclave 409: commitment is not on-chain yet" });
    expect(enclave.submitSignal).toHaveBeenCalledTimes(5);
    expect(enclave.authorize).not.toHaveBeenCalled();

    enclave.submitSignal.mockClear();
    const fewer = makeRelay(fakeChain(), enclave, { signalAttempts: 2 });
    fewer.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(fewer)).status).toBe("failed");
    expect(enclave.submitSignal).toHaveBeenCalledTimes(2);
  });

  it("does not hand the signal over again after another refusal", async () => {
    const enclave = fakeEnclave();
    enclave.submitSignal.mockRejectedValue(new EnclaveError(400, "ciphertext does not match its commitment"));
    const relay = makeRelay(fakeChain(), enclave);
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(relay)).toMatchObject({ status: "failed", error: "enclave 400: ciphertext does not match its commitment" });
    expect(enclave.submitSignal).toHaveBeenCalledTimes(1);
  });

  it("fails the job with the enclave's refusal when the API token is wrong", async () => {
    const refusal = new EnclaveError(401, "unauthorized (the relay's ENCLAVE_API_TOKEN is not the enclave's)");

    const atSubmit = fakeEnclave();
    atSubmit.submitSignal.mockRejectedValue(refusal);
    const first = makeRelay(fakeChain(), atSubmit);
    first.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(first)).toMatchObject({ status: "failed", error: expect.stringMatching(/401: unauthorized.*ENCLAVE_API_TOKEN/) });

    // The same refusal while authorizing a vault is about the relay, not the vault: no retries.
    const atAuthorize = fakeEnclave();
    atAuthorize.authorize.mockRejectedValue(refusal);
    const second = makeRelay(fakeChain({ vaults: { [FOLLOWER_VAULT]: {}, [OTHER_VAULT]: {} } }), atAuthorize);
    second.accept(COMMITMENT, CIPHERTEXT);
    expect(await settle(second)).toMatchObject({ status: "failed", results: [], error: expect.stringMatching(/401: unauthorized/) });
    expect(atAuthorize.authorize).toHaveBeenCalledTimes(1);
  });

  it("reads vault state a few vaults at a time and, without channels, submits one at a time from the relayer account", async () => {
    const vaults: Record<string, FakeVault> = {};
    for (let i = 0; i < 9; i++) vaults[contractId(10 + i)] = {};
    const chain = fakeChain({ vaults });
    const inFlight = { reads: 0, maxReads: 0, submits: 0, maxSubmits: 0 };
    const readState = chain.vaultState.getMockImplementation()!;
    chain.vaultState.mockImplementation(async (vault) => {
      inFlight.maxReads = Math.max(inFlight.maxReads, ++inFlight.reads);
      await sleep(5);
      inFlight.reads--;
      return readState(vault);
    });
    chain.submit.mockImplementation(async () => {
      inFlight.maxSubmits = Math.max(inFlight.maxSubmits, ++inFlight.submits);
      await sleep(2);
      inFlight.submits--;
      return { hash: "tx-ok" };
    });
    const relay = makeRelay(chain, fakeEnclave(), { readConcurrency: 3 });

    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);

    expect(job.results.map((r) => [r.vault, r.status])).toEqual(Object.keys(vaults).map((vault) => [vault, "submitted"]));
    expect(inFlight.maxReads).toBe(3);
    expect(inFlight.maxSubmits).toBe(1);
    expect(new Set(chain.submit.mock.calls.map(([source]) => source))).toEqual(new Set([RELAYER]));
    expect(job.results.every((r) => r.channel === undefined)).toBe(true);
    expect(job.fanOut).toMatchObject({ planned: true, maxInFlight: 1 });
  });
});

describe("transient network errors", () => {
  it("retries a dropped RPC call instead of failing the signal", async () => {
    const chain = fakeChain();
    chain.vaultCount.mockRejectedValueOnce(new TypeError("fetch failed")).mockRejectedValueOnce(new TypeError("fetch failed"));
    const relay = makeRelay(chain, fakeEnclave());
    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);
    expect(job.status).toBe("done");
    expect(job.results).toHaveLength(1);
    expect(chain.vaultCount).toHaveBeenCalledTimes(3);
  });

  it("does not retry contract or simulation errors", async () => {
    const chain = fakeChain();
    chain.vaultCount.mockRejectedValue(new Error("simulation failed: HostError"));
    const relay = makeRelay(chain, fakeEnclave());
    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/HostError/);
    expect(chain.vaultCount).toHaveBeenCalledTimes(1);
  });

  it("re-runs a failed signal when its commitment is posted again", async () => {
    const chain = fakeChain();
    chain.vaultCount.mockRejectedValueOnce(new Error("rpc down hard"));
    const relay = makeRelay(chain, fakeEnclave());
    relay.accept(COMMITMENT, CIPHERTEXT);
    expect((await settle(relay)).status).toBe("failed");
    relay.accept(COMMITMENT, CIPHERTEXT);
    const job = await settle(relay);
    expect(job.status).toBe("done");
    expect(job.error).toBeUndefined();
    expect(job.results).toHaveLength(1);
  });
});
