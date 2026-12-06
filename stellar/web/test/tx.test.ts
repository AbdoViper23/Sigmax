import { describe, expect, it } from "vitest";

import { amountError, formatPrice, formatToken, formatUsd, formatUsdCap, formatUsdValue, formatTokenValue } from "@/lib/format";
import { describeTxError, trackSigner, txHashOf } from "@/lib/tx";
import { WalletError } from "@/lib/wallet/adapter";
import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const U = 10_000_000n;

function signedEnvelope(): { xdr: string; hash: string } {
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), "1"), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.manageData({ name: "sigmax-test", value: "x" }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString("hex") };
}

describe("tracked signer", () => {
  it("reports signing, then submitted with the hash, before returning", async () => {
    const env = signedEnvelope();
    const heard: [string, string | undefined][] = [];
    const signer = trackSigner(async () => {
      heard.push(["wallet", undefined]);
      return env.xdr;
    }, (phase, hash) => heard.push([phase, hash]));
    const out = await signer("unsigned", Networks.TESTNET);
    expect(out).toBe(env.xdr);
    expect(heard).toEqual([
      ["signing", undefined],
      ["wallet", undefined],
      ["submitted", env.hash],
    ]);
  });

  it("does not report submitted when the wallet refuses", async () => {
    const heard: string[] = [];
    const signer = trackSigner(async () => {
      throw new WalletError("User declined", "rejected");
    }, (phase) => heard.push(phase));
    await expect(signer("x", Networks.TESTNET)).rejects.toThrow(/declined/);
    expect(heard).toEqual(["signing"]);
  });

  it("hashes a signed envelope, and gives undefined for garbage", () => {
    const env = signedEnvelope();
    expect(txHashOf(env.xdr, Networks.TESTNET)).toBe(env.hash);
    expect(txHashOf("not xdr", Networks.TESTNET)).toBeUndefined();
  });
});

describe("transaction errors, said plainly", () => {
  const msg = (e: unknown, a: Parameters<typeof describeTxError>[1]) => describeTxError(e, a).message;

  it("keeps the raw cause", () => {
    const p = describeTxError(new WalletError("User declined access", "rejected"), "deposit");
    expect(p.message).toMatch(/declined in your wallet/);
    expect(p.detail).toBe("User declined access");
    expect(describeTxError(new Error("weird"), "renew")).toEqual({
      message: "Could not renew the copying period. Nothing changed: try again, and if it keeps failing, open the details below.",
      detail: "weird",
    });
  });

  it("covers every case both old tables matched", () => {
    expect(msg(new WalletError("no wallet", "unavailable"), "create")).toMatch(/No wallet answered/);
    expect(msg(new Error("User declined access"), "pause")).toMatch(/declined in your wallet/);
    expect(msg(new Error("request denied"), "create")).toMatch(/declined in your wallet/);
    expect(msg(new Error("Account not found: GABC"), "create")).toMatch(/Friendbot/);
    expect(msg(new Error("Resource Missing"), "deposit")).toMatch(/Friendbot/);
    expect(msg(new Error("tx failed: txInsufficientBalance"), "deposit")).toMatch(/enough XLM to pay the network fee/);
    expect(msg(new Error("tx_insufficient_fee"), "deposit")).toMatch(/enough XLM/);
    expect(msg(new Error("send TRY_AGAIN_LATER"), "deposit")).toMatch(/busy/);
    expect(msg(new Error("transaction failed: txBAD_SEQ"), "limits")).toMatch(/went first/);
    expect(msg(new Error("transaction timed out: NOT_FOUND"), "deposit")).toMatch(/do not sign again/);
    expect(msg(new Error("tx txTOO_LATE"), "create")).toMatch(/do not sign again/);
    expect(msg(new Error("HostError: Error(Contract, #13)"), "deposit")).toMatch(/trustline/);
    expect(msg(new Error("HostError: Error(Contract, #14)"), "withdraw")).toMatch(/above 0/);
    expect(msg(new Error("HostError: Error(Contract, #22)"), "cancel")).toMatch(/No owner handover/);
    expect(msg(new Error("HostError: Error(Auth, InvalidAction)"), "pause")).toMatch(/Only the vault's owner/);
    expect(msg(new Error("HostError: Error(Auth, InvalidAction)"), "commit")).toMatch(/did not authorize/);
    expect(msg(new Error("Failed to fetch"), "withdraw")).toMatch(/did not answer/);
  });

  it("reads contract errors in the light of the action", () => {
    const e = new Error("simulation failed: HostError: Error(Contract, #10)");
    expect(msg(e, "deposit")).toMatch(/Your wallet holds less/);
    expect(msg(e, "withdraw")).toMatch(/The vault holds less/);
    expect(msg(new Error("HostError: Error(Contract, #1)"), "limits")).toMatch(/refused these limits/);
    expect(msg(new Error("HostError: Error(Contract, #1)"), "create")).toMatch(/refused these limits/);
    expect(msg(new Error("HostError: Error(Contract, #1)"), "deposit")).toMatch(/Could not deposit/);
  });
});

describe("amount precision", () => {
  it("lists 2 to 4 decimals, cut, never rounded up", () => {
    expect(formatToken(20n * U)).toBe("20.00");
    expect(formatToken(23_000_000n)).toBe("2.30");
    expect(formatToken(167_238_999n)).toBe("16.7238");
    expect(formatToken(18_356_913_947n)).toBe("1,835.6913");
    expect(formatToken(0n)).toBe("0.00");
  });

  it("shows every decimal for detail, and for amounts too small for 4", () => {
    expect(formatToken(18_356_913_947n, "detail")).toBe("1,835.6913947");
    expect(formatToken(20n * U, "detail")).toBe("20.00");
    expect(formatToken(123n)).toBe("0.0000123");
  });

  it("shows USD at 2 decimals, prices at 4, caps whole when round", () => {
    expect(formatUsd(10_196_800_000n)).toBe("$1,019.68");
    expect(formatUsd(250_000_000n)).toBe("$25.00");
    expect(formatUsdValue(5)).toBe("$5.00");
    expect(formatTokenValue(16.72381)).toBe("16.7238");
    expect(formatPrice(0.113192)).toBe("0.1132");
    expect(formatUsdCap(100)).toBe("$100");
    expect(formatUsdCap(12.5)).toBe("$12.50");
  });
});

describe("amount validation never clamps", () => {
  it("reports amounts instead of fixing them", () => {
    const deposit = (t: string, available: bigint | undefined) => amountError(t, { available, symbol: "USDC", action: "deposit" });
    const withdraw = (t: string, available: bigint | undefined) => amountError(t, { available, symbol: "USDC", action: "withdraw" });
    expect(deposit("", 10n * U)).toMatch(/Enter how much to deposit/);
    expect(withdraw("", 10n * U)).toMatch(/Enter how much to withdraw/);
    expect(deposit("1.123456789", 10n * U)).toMatch(/7 decimals/);
    expect(withdraw("0", 10n * U)).toMatch(/above 0/);
    expect(deposit("11", 10n * U)).toBe("Your wallet holds 10.00 USDC. Enter that much or less.");
    expect(withdraw("11", 10n * U)).toBe("The vault holds 10.00 USDC. Enter that much or less.");
    expect(deposit("10.0000001", 10n * U)).toMatch(/holds 10.00 USDC/);
    expect(deposit("1", 5_000_001n)).toMatch(/holds 0.5000001 USDC/);
    expect(withdraw("10", 10n * U)).toBeNull();
    expect(deposit("5", undefined)).toBeNull();
  });
});
