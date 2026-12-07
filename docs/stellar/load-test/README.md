# Load test: one signal, 50 vaults (Stellar Testnet)

One leader, 50 follower vaults, one signal at a time, everything on Stellar Testnet with nothing mocked.
Each vault had 20 USDC and a policy capping entries at $50 per trade and a 5% oracle band. The entry asked
each vault to spend 50% of its USDC (10 USDC each, 500 USDC in total). The venue is the shallow Aquarius demo
pool (about 9,500 USDC / 80,000 XLM, 1% fee), aligned to the Reflector price before every signal. Measured
on 2026-12-06 against the deployment in `stellar/deployments/testnet.json`. The full per-vault reports, with
every transaction, are the numbered files in this folder.

Reproduce with `pnpm load-test setup` (creates and funds the fleet, resumable) and
`pnpm load-test run --label <name>` (see `stellar/scripts/load-test.ts`).

## Results

| Run | Signal | Filled / skipped | Commit to last fill | Ledgers | Fill price range (USDC per XLM) | Cost vs oracle, median / worst |
| --- | --- | --- | --- | --- | --- | --- |
| [1. Before](1-baseline.md) | entry | 18 / 32 | 160 s | 29 | 0.1203 – 0.1246 | 291 / 472 bps |
| [1. Before](1-baseline.md) | close | 0 / 50 | | | | |
| [2. Fair allocation, one at a time](2-allocation-entry.md) | entry | **50 / 0** | 265 s | 50 | 0.1194 – 0.1231 | 262 / 416 bps |
| [3. Fair allocation, one at a time](3-allocation-close.md) | close | **50 / 0** | 290 s | 55 | 0.1132 – 0.1168 | 263 / 401 bps |
| [4. Fair allocation, 5 channels](4-channels-entry.md) | entry | **50 / 0** | **60 s** | **10** | 0.1192 – 0.1228 | 261 / 417 bps |
| [5. Fair allocation, 5 channels](5-channels-close.md) | close | **50 / 0** | **90 s** | **12** | 0.1132 – 0.1167 | 257 / 400 bps |

Cost is the fill against the Reflector price read just before the commit; it includes the pool's 1% fee.

## What changed between run 1 and runs 2–5

- **Before:** the relay served vaults in factory order, and each authorization took whatever pool depth
  was left. The first 18 vaults used it up and moved the price, so the other 32 fell outside their 5% oracle
  band and were skipped. Whoever was created first got the best price.
- **Fair allocation:** before signing anything, the enclave reads every follower and computes one budget for
  the signal: the smaller of the per-signal depth cap (2% of the pool's input reserve) and the largest total
  input whose last unit still fills inside the tightest follower band (constant-product maths, less a 0.5%
  margin). Every vault gets the same fraction of what it asked for, and the relay serves them in a random
  order. On this pool the band bound first: the budget was about 150 USDC, so each vault bought about 3 USDC
  of XLM instead of 18 vaults buying 10 USDC and 32 buying nothing.
- **Channel accounts:** with 5 funded channel accounts the relay keeps up to 5 swaps in flight, each from its
  own account, so sequence numbers never collide. The same 50 fills landed in 10 ledgers instead of 50. One
  swap out of 100 needed a second attempt; `min_out` was never loosened.

## Reading the numbers

- **The cost is dominated by this pool.** The budget is by design the most the pool can take inside every
  follower's band, so the last fills sit near the band edge (about 4%, under the 5% limit). The demo pool is
  shallow; a deep Mainnet pool absorbs the same signal with far less impact.
- **The close in runs 1 and 2 was refused on purpose.** After the entry the pool sat 3.4–3.8% from the oracle,
  beyond the enclave's 3% Testnet deviation limit, and nothing arbitrages Testnet pools back. For runs 3 and 5
  the pool was re-aligned before the close, as arbitrage does on Mainnet.
- **Exits were scaled too.** In runs 3 and 5 the vaults held more XLM than the pool could absorb inside the
  band, so each sold the same share of its position and keeps the rest, with the close signal used, until the
  leader sends another close.
- **Pro-rata favours size.** Every vault gets the same fraction, so a larger vault gets a larger share. Until
  subscriptions gate followers, someone can create many vaults to take more of a signal's budget.
- **Signals still run one at a time.** Channels parallelise the vaults of one signal, not separate signals.
