/**
 * Bounded concurrency for the relay: RPC reads, and the vaults of one signal when channel accounts
 * let several swaps be in flight (see `submission.ts` for who submits them).
 */

/**
 * `Promise.all(items.map(f))` with at most `limit` calls in flight. `f` gets each item and its
 * index; results keep the order of `items`. After a rejection no further call is started, and the
 * first rejection is rethrown once the calls already in flight have settled, so nothing started
 * here is still running when this returns.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, f: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < items.length) {
      const i = next++;
      try {
        out[i] = await f(items[i]!, i);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (failure) throw failure.error;
  return out;
}
