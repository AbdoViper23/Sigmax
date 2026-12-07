import { ChainError } from "@sigmax/stellar-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VaultIndex } from "../src/vault-index.js";
import { contractId, fakeChain, LEADER, OTHER_LEADER, type FakeVault } from "./fakes.js";

const REFRESH_MS = 10 * 60_000;
const quiet = { log: () => {} };

afterEach(() => {
  vi.useRealTimers();
});

describe("vault index", () => {
  it("reads only the factory entries it has not seen", async () => {
    const [a, b, c, d] = [contractId(1), contractId(2), contractId(3), contractId(4)];
    const chain = fakeChain({ vaults: { [a]: {}, [b]: { leader: OTHER_LEADER }, [c]: {} } });
    const index = new VaultIndex(chain, quiet);

    expect(await index.followers(LEADER)).toEqual([a, c]);
    expect(await index.followers(OTHER_LEADER)).toEqual([b]);
    expect(chain.vaultPolicy).toHaveBeenCalledTimes(3);
    expect(chain.vaultPage.mock.calls).toEqual([[0, 50]]);

    chain.vaults[d] = {};
    expect(await index.followers(LEADER)).toEqual([a, c, d]);
    expect(chain.vaultPolicy).toHaveBeenCalledTimes(4);
    expect(chain.vaultPolicy).toHaveBeenLastCalledWith(d);
    expect(chain.vaultPage).toHaveBeenLastCalledWith(3, 50);
  });

  it("pages through a long factory index with a bounded number of reads in flight", async () => {
    const vaults: Record<string, FakeVault> = {};
    for (let i = 0; i < 120; i++) vaults[contractId(i)] = { leader: i % 40 === 0 ? LEADER : OTHER_LEADER };
    const chain = fakeChain({ vaults });
    let inFlight = 0;
    let most = 0;
    const readPolicy = chain.vaultPolicy.getMockImplementation()!;
    chain.vaultPolicy.mockImplementation(async (vault) => {
      most = Math.max(most, ++inFlight);
      await Promise.resolve();
      inFlight--;
      return readPolicy(vault);
    });
    const index = new VaultIndex(chain, { ...quiet, concurrency: 5 });

    expect(await index.followers(LEADER)).toEqual([contractId(0), contractId(40), contractId(80)]);
    expect(chain.vaultPage.mock.calls).toEqual([
      [0, 50],
      [50, 50],
      [100, 50],
    ]);
    expect(most).toBe(5);
  });

  it("reads every leader again once the refresh interval has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const [a, b] = [contractId(1), contractId(2)];
    const chain = fakeChain({ vaults: { [a]: {}, [b]: { leader: OTHER_LEADER } } });
    const index = new VaultIndex(chain, { ...quiet, refreshIntervalMs: REFRESH_MS });
    expect(await index.followers(LEADER)).toEqual([a]);

    // Both owners call `set_policy`: `a` leaves the leader and `b` joins.
    chain.vaults[a] = { leader: OTHER_LEADER };
    chain.vaults[b] = {};
    vi.advanceTimersByTime(REFRESH_MS - 1);
    expect(await index.followers(LEADER)).toEqual([a]);
    expect(chain.vaultPolicy).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1);
    expect(await index.followers(LEADER)).toEqual([b]);
    expect(chain.vaultPolicy).toHaveBeenCalledTimes(4);
  });

  it("keeps serving the other vaults when one cannot be read, and tries that one again at the next refresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const [a, b] = [contractId(1), contractId(2)];
    const chain = fakeChain({ vaults: { [a]: {}, [b]: {} } });
    chain.vaultPolicy.mockRejectedValueOnce(new ChainError(`policy on ${a} failed`, "HostError"));
    const index = new VaultIndex(chain, { ...quiet, refreshIntervalMs: REFRESH_MS });

    expect(await index.followers(LEADER)).toEqual([b]);
    expect(await index.followers(LEADER)).toEqual([b]);
    expect(chain.vaultPolicy).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(REFRESH_MS);
    expect(await index.followers(LEADER)).toEqual([a, b]);
  });

  it("fails a lookup on a dropped connection and leaves the index as it was", async () => {
    const [a, b] = [contractId(1), contractId(2)];
    const chain = fakeChain({ vaults: { [a]: {}, [b]: {} } });
    chain.vaultPolicy.mockRejectedValueOnce(new TypeError("fetch failed"));
    const index = new VaultIndex(chain, quiet);

    await expect(index.followers(LEADER)).rejects.toThrow("fetch failed");
    expect(await index.followers(LEADER)).toEqual([a, b]);
    // Nothing was kept from the failed lookup: both vaults were read again.
    expect(chain.vaultPolicy.mock.calls.filter(([vault]) => vault === b)).toHaveLength(2);
  });
});
