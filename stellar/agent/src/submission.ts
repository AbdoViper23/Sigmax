/**
 * Who submits a signal's swaps, and in which order.
 *
 * A Stellar transaction carries its source account's next sequence number, so one account can have
 * one transaction in flight. By default every swap goes out from the relayer's own account, one at
 * a time. With channel accounts configured, each swap in flight takes a channel of its own as
 * transaction source and fee payer and hands it back once it has landed or failed, so no two
 * transactions ever compete for one sequence number.
 */

import type { Signer } from "@sigmax/stellar-client";

/** An account that is the source of, and pays the fee for, the transactions it submits. */
export interface SubmitAccount {
  publicKey: string;
  signer: Signer;
}

/** Accounts handed out one caller at a time. A caller that finds none free waits for the next one returned. */
export class AccountPool {
  private readonly idle: SubmitAccount[];
  private readonly waiting: ((account: SubmitAccount) => void)[] = [];

  constructor(accounts: readonly SubmitAccount[]) {
    if (accounts.length === 0) throw new Error("an account pool needs at least one account");
    this.idle = [...accounts];
  }

  /** Run `f` with an account no other call holds. The account returns to the pool when `f` settles. */
  async use<T>(f: (account: SubmitAccount) => Promise<T>): Promise<T> {
    const account = this.idle.shift() ?? (await new Promise<SubmitAccount>((resolve) => this.waiting.push(resolve)));
    try {
      return await f(account);
    } finally {
      const next = this.waiting.shift();
      if (next) next(account);
      else this.idle.push(account);
    }
  }
}

/**
 * A copy of `items` in uniformly random order (Fisher-Yates). `randomInt(n)` returns a whole number
 * from 0 to n - 1; the relay passes `crypto.randomInt`.
 */
export function shuffle<T>(items: readonly T[], randomInt: (n: number) => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
