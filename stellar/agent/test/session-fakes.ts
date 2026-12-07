/** Sign a leader in with a real ed25519 key, as the web app does with the wallet (SEP-53). */

import { Keypair } from "@stellar/stellar-sdk";

import type { Sessions } from "../src/session.js";

/** A session token for `kp`: challenge, SEP-53 signature (base64, as Freighter returns it), session. */
export async function signIn(sessions: Pick<Sessions, "challenge" | "open">, kp: Keypair): Promise<string> {
  const c = sessions.challenge(kp.publicKey());
  if (!c.ok) throw new Error(c.error);
  const signature = Buffer.from(kp.signMessage(c.value.message)).toString("base64");
  const s = sessions.open(kp.publicKey(), c.value.message, signature);
  if (!s.ok) throw new Error(s.error);
  return s.value.token;
}
