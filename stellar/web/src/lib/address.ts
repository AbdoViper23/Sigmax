import { StrKey } from "@stellar/stellar-sdk";

/** A classic Stellar account (G...), the only kind of leader identity. */
export const isAccountAddress = (s: string) => StrKey.isValidEd25519PublicKey(s);

/** A contract address (C...), for example a vault. */
export const isContractAddress = (s: string) => StrKey.isValidContract(s);
