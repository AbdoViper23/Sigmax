# ADR 0002: Who submits the swap

- **Status:** Accepted. Decision 1 implemented and verified on Testnet on 2026-12-06 (decisions.md, D13).
- **Date:** 2026-11-24
- **Related:** [ARCHITECTURE.md](../ARCHITECTURE.md) (signal lifecycle, steps 4 to 6) ·
  [decisions.md](../decisions.md) D13, D14 · [ADR 0001](0001-smart-account-vaults-and-aquarius-first.md)

## Context

A copied trade needs three off-chain steps: read the chain, decide and sign the swap, and submit the
transaction. The enclave signs. The question is which process does the other two.

In the first Tranche 1 build the relayer did both. It read each vault, the pools and the oracle, handed
that snapshot to the enclave, and submitted what the enclave signed. A review in November 2026 showed
what this costs: whoever feeds the enclave its view of the chain decides the size, the price floor and
the timing of every trade inside the vault's limits, and reads every trade plan before it lands.

Two separate powers are involved:

1. **Supplying state.** With a false snapshot the caller can push a fill to the edge of the vault's
   oracle band, raise a trade to the vault's caps, and delay execution inside the signal's age limit.
2. **Seeing the plan first.** Whoever receives the signed authorization knows the pair, the direction and
   the size a few seconds before the chain does, and chooses the order in which vaults fill.

## Decision

1. **The enclave reads chain state itself.** It queries Stellar RPC for the signal record, the vault, the
   pools, the oracle and the ledger, and accepts nothing but a commitment, a vault address and a nonce
   from its caller. It will not plan a trade for a signal whose commitment it has not seen on-chain, and
   it picks the ledger an authorization expires at. This removes the first power from the relayer.
2. **An external relayer keeps submitting, for now.** The relayer receives each signed authorization,
   builds the transaction, pays the fee and submits it, from a pool of channel accounts. It can no longer
   change a trade. It can still see each plan a few seconds early, order the fills, or withhold them.
3. **Submission moves into the enclave together with hardware attestation (Tranche 2).** Once the enclave
   is attested, it will build and submit the transactions itself from fee accounts whose keys it holds,
   and the relay will only store ciphertext. That removes the second power.

## Why not move submission into the enclave now

- **It buys nothing in software mode.** Until attestation, the party running the enclave can read every
  signal anyway, and it is the same party that runs the relayer. Hiding the plan from the relayer hides it
  from nobody.
- **It grows the code that must be trusted.** Building, simulating, assembling, signing, resubmitting and
  polling a Soroban transaction, plus fee-account sequence handling, would all sit beside the signing
  key. That code is better added when the image is measured and reproducible, so its size is reviewed
  once, in the form that ships.
- **The relayer's work is not wasted.** Channel accounts, retries and the load test are built behind the
  same narrow interface (`authorize` in, signed entry out), so the fan-out logic moves with little change.

## Consequences

- The relayer is untrusted for trade size, price floor and timing. A vault still re-checks every limit
  on-chain, as before.
- Until step 3 lands, the relayer is trusted not to trade ahead of followers on what it sees. This is
  stated in the README. Short-lived authorizations (20 ledgers) limit how long a plan can be held.
- The enclave gains an HTTP client with TLS and a JSON-RPC reader. In the attested enclave, TLS ends
  inside the enclave and two independent RPC providers must agree, so the relayer is not on the data path.
- The enclave's reads add a few seconds per vault. The 50-vault load test measures this.
- Step 3 needs fee accounts whose keys live in the enclave. Their loss is bounded by their XLM balance.
