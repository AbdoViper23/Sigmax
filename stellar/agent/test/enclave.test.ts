import { afterEach, describe, expect, it, vi } from "vitest";

import { EnclaveClient, EnclaveError } from "../src/enclave.js";
import { CIPHERTEXT, COMMITMENT, FOLLOWER_VAULT, OTHER_VAULT } from "./fakes.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

/** Replace `fetch` with one that answers every request with `status` and `body`. */
function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const headersOf = (init: RequestInit | undefined) => new Headers(init?.headers);

const authorizeInput = { commitment: COMMITMENT, vault: FOLLOWER_VAULT, nonce: -7n };
const bodyOf = (init: RequestInit | undefined) => JSON.parse(init!.body as string) as unknown;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("enclave client", () => {
  it("sends the API token on every request when one is configured", async () => {
    const fetchMock = stubFetch(200, { status: "skipped", reason: "paused" });
    const client = new EnclaveClient("http://enclave.test/", TOKEN);

    await client.keys();
    await client.submitSignal(COMMITMENT, CIPHERTEXT);
    await client.authorize(authorizeInput);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "http://enclave.test/keys",
      "http://enclave.test/signals",
      "http://enclave.test/authorize",
    ]);
    for (const [, init] of fetchMock.mock.calls) expect(headersOf(init).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headersOf(fetchMock.mock.calls[1]![1]).get("content-type")).toBe("application/json");
  });

  it("sends no authorization header without a token", async () => {
    const fetchMock = stubFetch(200, { accepted: true });
    await new EnclaveClient("http://enclave.test").submitSignal(COMMITMENT, CIPHERTEXT);
    expect(headersOf(fetchMock.mock.calls[0]![1]).has("authorization")).toBe(false);
  });

  it("sends only the commitment and the ciphertext with a signal", async () => {
    const fetchMock = stubFetch(200, { accepted: true });
    await new EnclaveClient("http://enclave.test").submitSignal(COMMITMENT, CIPHERTEXT);
    expect(bodyOf(fetchMock.mock.calls[0]![1])).toEqual({ commitment: COMMITMENT, ciphertext: CIPHERTEXT });
  });

  it("sends only the commitment, the vault and the nonce to authorize, and no chain state", async () => {
    const fetchMock = stubFetch(200, { status: "skipped", reason: "vault is paused" });
    await new EnclaveClient("http://enclave.test").authorize(authorizeInput);
    expect(bodyOf(fetchMock.mock.calls[0]![1])).toEqual({ commitment: COMMITMENT, vault: FOLLOWER_VAULT, nonce: "-7" });
  });

  it("sends only the commitment and the vaults to plan, and returns the allocations and the budget", async () => {
    const answer = {
      allocations: [
        { vault: FOLLOWER_VAULT, amount_in: "1250000" },
        { vault: OTHER_VAULT, skipped: "allocation below the minimum trade" },
      ],
      budget: { CPOOL: "1250000" },
    };
    const fetchMock = stubFetch(200, answer);
    const client = new EnclaveClient("http://enclave.test", TOKEN);

    await expect(client.plan(COMMITMENT, [FOLLOWER_VAULT, OTHER_VAULT])).resolves.toEqual(answer);
    expect(fetchMock.mock.calls[0]![0]).toBe("http://enclave.test/plan");
    expect(fetchMock.mock.calls[0]![1]?.method).toBe("POST");
    expect(headersOf(fetchMock.mock.calls[0]![1]).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(bodyOf(fetchMock.mock.calls[0]![1])).toEqual({ commitment: COMMITMENT, vaults: [FOLLOWER_VAULT, OTHER_VAULT] });
  });

  it("says which side to fix when the enclave answers 401", async () => {
    stubFetch(401, { error: "unauthorized" });
    const wrong = new EnclaveClient("http://enclave.test", TOKEN).submitSignal(COMMITMENT, CIPHERTEXT);
    await expect(wrong).rejects.toThrow(/^enclave 401: unauthorized \(the relay's ENCLAVE_API_TOKEN is not the enclave's\)$/);

    const missing = new EnclaveClient("http://enclave.test").submitSignal(COMMITMENT, CIPHERTEXT);
    await expect(missing).rejects.toThrow(/set ENCLAVE_API_TOKEN for the relay/);
    await expect(missing).rejects.toMatchObject({ status: 401 });
  });

  it("reports other refusals with their status", async () => {
    stubFetch(404, { error: "unknown signal" });
    const refused = new EnclaveClient("http://enclave.test").authorize(authorizeInput);
    await expect(refused).rejects.toBeInstanceOf(EnclaveError);
    await expect(refused).rejects.toMatchObject({ status: 404, message: "enclave 404: unknown signal" });

    stubFetch(409, { error: "commitment is not on-chain yet" });
    const early = new EnclaveClient("http://enclave.test").submitSignal(COMMITMENT, CIPHERTEXT);
    await expect(early).rejects.toMatchObject({ status: 409, message: "enclave 409: commitment is not on-chain yet" });

    stubFetch(502, { error: "chain read failed: timeout" });
    const unread = new EnclaveClient("http://enclave.test").authorize(authorizeInput);
    await expect(unread).rejects.toMatchObject({ status: 502, message: "enclave 502: chain read failed: timeout" });

    stubFetch(503, { error: "other authorizations for this signal kept changing the trade; retry" });
    const busy = new EnclaveClient("http://enclave.test").authorize(authorizeInput);
    await expect(busy).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/^enclave 503: other authorizations/) });

    stubFetch(404, { error: "unknown signal" });
    const unplanned = new EnclaveClient("http://enclave.test").plan(COMMITMENT, [FOLLOWER_VAULT]);
    await expect(unplanned).rejects.toMatchObject({ status: 404, message: "enclave 404: unknown signal" });
  });
});
