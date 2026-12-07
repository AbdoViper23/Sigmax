/**
 * A private session with the relay for one address: one wallet signature proves the connected
 * wallet controls the address, and the relay hands back a short-lived token for the routes only
 * that address may read. A token is for its address; each route checks the role itself: the
 * leader's open trades, encrypted notebook and every amount of its own signal runs, or a vault
 * owner's open trades, outcomes and exits. It moves no funds and signs no transaction.
 *
 *   POST /sessions/:address/challenge -> { message, expiresAt }
 *   sign `message` with the wallet (SEP-53 `signMessage`), checked here before it is sent
 *   POST /sessions/:address { message, signature } -> { token, expiresAt }
 *
 * A relay without the generic routes (404) is asked on the older leader routes instead,
 * `POST /leaders/:address/session/challenge` and `POST /leaders/:address/session`; the token is
 * then opened on the route family that issued the challenge (`relay.sessionChallenge`).
 *
 * The app signs a relay-issued message only when its first line is exactly `Sigmax session` (or
 * the older `Sigmax leader session`) and its second line is exactly `Address: <the connected
 * address>` (`isSessionChallenge`). Any other text is refused before the wallet is asked: a relay
 * that sent the notebook key message (`lib/notebook.ts`) as a "challenge" would otherwise obtain
 * the key to the leader's private notes.
 *
 * The token lives in memory and in this tab's sessionStorage (it survives a reload, not a new tab),
 * for 12 hours at most. A relay restart forgets every token: the first 401 signs in again once,
 * without asking first; a second 401 ends the session and the page asks again. Sign-in is
 * single-flight per address, so several readers never raise several wallet prompts.
 *
 * Use `useSession(address)` in components (`useLeaderSession` is the same hook under its older
 * name), `withSession` outside React.
 */

import { useCallback, useSyncExternalStore } from "react";

import { errorMessage } from "./format";
import { relay, RelayError, type SessionChallenge, type SessionToken } from "./relay";
import { WalletError } from "./wallet/adapter";
import { useWallet } from "./wallet/context";

/** First line of every challenge the relay issues on `POST /sessions/:address/challenge` (`stellar/agent/src/session.ts`). */
export const CHALLENGE_HEADER = "Sigmax session";

/** First line of a challenge from the older leader routes; still accepted while relays switch. */
export const LEGACY_CHALLENGE_HEADER = "Sigmax leader session";

/** Every first line a challenge may have. Nothing else is ever signed as a session challenge. */
export const CHALLENGE_HEADERS: readonly string[] = [CHALLENGE_HEADER, LEGACY_CHALLENGE_HEADER];

/**
 * True when `message` is a session challenge for `address`: its first line is exactly one of
 * `CHALLENGE_HEADERS` and its second is exactly `Address: <address>`. Everything else is refused
 * unsigned.
 */
export function isSessionChallenge(message: unknown, address: string): message is string {
  if (typeof message !== "string" || message.length > 2_000 || !address) return false;
  const lines = message.split("\n");
  return CHALLENGE_HEADERS.includes(lines[0]!) && lines[1] === `Address: ${address}`;
}

// -- the token store ------------------------------------------------------------------------------

interface Stored {
  token: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
}

/** A minute's margin: a token about to expire is treated as gone. */
const MARGIN_MS = 60_000;
const storageKey = (address: string) => `sigmax.session.${address}`;

const memory = new Map<string, Stored>();
const flights = new Map<string, Promise<string>>();
const problems = new Map<string, string | null>();
const listeners = new Set<() => void>();

function emit() {
  snapshots.clear();
  for (const l of listeners) l();
}

function readStored(address: string): Stored | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(storageKey(address)) ?? "null") as Partial<Stored> | null;
    return v && typeof v.token === "string" && typeof v.expiresAt === "number" ? { token: v.token, expiresAt: v.expiresAt } : null;
  } catch {
    return null;
  }
}

function writeStored(address: string, s: Stored | null) {
  try {
    if (s) sessionStorage.setItem(storageKey(address), JSON.stringify(s));
    else sessionStorage.removeItem(storageKey(address));
  } catch {
    // No sessionStorage (private mode, tests): the token stays in memory only.
  }
}

/** The address's live token, or null. Reads this tab's sessionStorage once after a reload. */
export function sessionToken(address: string, now = Date.now()): string | null {
  const s = memory.get(address) ?? readStored(address);
  if (!s || s.expiresAt - MARGIN_MS <= now) {
    if (s) forget(address);
    return null;
  }
  memory.set(address, s);
  return s.token;
}

function forget(address: string, token?: string) {
  const s = memory.get(address) ?? readStored(address);
  if (token && s && s.token !== token) return; // a newer token replaced it meanwhile
  memory.delete(address);
  writeStored(address, null);
}

/** End the session in this tab (the relay's token simply expires). */
export function signOut(address: string) {
  forget(address);
  problems.set(address, null);
  emit();
}

/** Fired by the wallet provider when the user disconnects (`detail`: the address that was connected). */
export const WALLET_DISCONNECT_EVENT = "sigmax:wallet-disconnect";

// Disconnecting ends the address's private session in this tab.
if (typeof window !== "undefined") {
  window.addEventListener(WALLET_DISCONNECT_EVENT, (e) => {
    const address = (e as CustomEvent<unknown>).detail;
    if (typeof address === "string") signOut(address);
  });
}

// -- signing in -------------------------------------------------------------------------------------

/** What signing in needs from the outside world; the relay and the wallet by default. */
export interface SessionDeps {
  challenge: (address: string) => Promise<SessionChallenge>;
  /** `challenge`: the one `message` came from (it says which relay route family issued it). */
  open: (address: string, message: string, signature: string, challenge?: SessionChallenge) => Promise<SessionToken>;
  /** The wallet's SEP-53 signature of `message`, standard base64. */
  sign: (message: string) => Promise<string>;
}

/** The relay's half of `SessionDeps`. */
export const relaySession: Pick<SessionDeps, "challenge" | "open"> = {
  challenge: (address) => relay.sessionChallenge(address),
  open: (address, message, signature, challenge) => relay.openSession(address, message, signature, { route: challenge?.route }),
};

/** Thrown when the relay asked to sign something that is not a session challenge for this address. */
export class ForeignMessageError extends Error {
  constructor() {
    super("The relay asked to sign a message that is not a Sigmax session challenge for your address, so nothing was signed.");
    this.name = "ForeignMessageError";
  }
}

/**
 * Sign in: challenge, check, sign, open. Single-flight per address: a second call while one runs
 * waits for the same wallet prompt. Resolves to the token.
 */
export function signIn(address: string, deps: SessionDeps): Promise<string> {
  const running = flights.get(address);
  if (running) return running;
  const flight = (async () => {
    const issued = await deps.challenge(address);
    const message = issued?.message;
    if (!isSessionChallenge(message, address)) throw new ForeignMessageError();
    const signature = await deps.sign(message);
    const opened = await deps.open(address, message, signature, issued);
    const expiresAt = Date.parse(opened.expiresAt);
    if (typeof opened.token !== "string" || !opened.token || !Number.isFinite(expiresAt)) throw new Error("The relay sent an unreadable session.");
    const s = { token: opened.token, expiresAt };
    memory.set(address, s);
    writeStored(address, s);
    problems.set(address, null);
    return s.token;
  })();
  flights.set(address, flight);
  emit();
  const done = () => {
    if (flights.get(address) === flight) flights.delete(address);
    emit();
  };
  flight.then(done, done);
  return flight;
}

/** Thrown by `withSession` when there is no session and it may not ask for one. */
export class SessionLockedError extends Error {
  constructor(message = "Unlock your private view first.") {
    super(message);
    this.name = "SessionLockedError";
  }
}

/**
 * Run `fn` with the address's token. No token: sign in first when `prompt`, otherwise throw
 * `SessionLockedError`. A 401 (the relay restarted, or the token expired) signs in again once,
 * without asking, and runs `fn` again; a second 401 ends the session and throws
 * `SessionLockedError`, so the page asks again.
 */
export async function withSession<T>(address: string, deps: SessionDeps, fn: (token: string) => Promise<T>, opts: { prompt?: boolean } = {}): Promise<T> {
  let token = sessionToken(address);
  if (!token) {
    if (!opts.prompt) throw new SessionLockedError();
    token = await signIn(address, deps);
  }
  try {
    return await fn(token);
  } catch (e) {
    if (!(e instanceof RelayError && e.status === 401)) throw e;
    forget(address, token);
    emit();
  }
  // Another reader may have signed in again meanwhile: use its token rather than ask twice.
  const fresh = sessionToken(address) ?? (await signIn(address, deps));
  try {
    return await fn(fresh);
  } catch (e) {
    if (!(e instanceof RelayError && e.status === 401)) throw e;
    forget(address, fresh);
    const ended = "The relay ended your private session. Unlock again to continue.";
    problems.set(address, ended);
    emit();
    throw new SessionLockedError(ended);
  }
}

/** A sign-in failure in words for the person signing in. */
export function sessionProblem(e: unknown): string {
  if (e instanceof WalletError && e.code === "rejected") return "You declined in your wallet, so nothing was shared. Unlock again when you are ready.";
  if (e instanceof ForeignMessageError || e instanceof SessionLockedError) return e.message;
  if (e instanceof RelayError) {
    if (e.status === 0) return "The Sigmax relay did not answer. Check your connection, then try again.";
    if (e.status === 429) return "Too many sign-ins from this address. Wait a minute, then try again.";
    return `The relay did not open your private session: ${e.message}`;
  }
  return errorMessage(e);
}

// -- the hook ---------------------------------------------------------------------------------------

/**
 * `locked`: no session in this tab. `unlocking`: waiting for the wallet or the relay.
 * `unlocked`: `token` is live.
 */
export type SessionStatus = "locked" | "unlocking" | "unlocked";

export interface SessionSnapshot {
  status: SessionStatus;
  token: string | null;
  /** The last failure, in plain words; null when none. */
  error: string | null;
}

const snapshots = new Map<string, SessionSnapshot>();

function snapshot(address: string): SessionSnapshot {
  let s = snapshots.get(address);
  if (!s) {
    const token = sessionToken(address);
    s = { status: flights.has(address) ? "unlocking" : token ? "unlocked" : "locked", token, error: problems.get(address) ?? null };
    snapshots.set(address, s);
  }
  return s;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const LOCKED: SessionSnapshot = { status: "locked", token: null, error: null };

export interface Session extends SessionSnapshot {
  /** Ask the wallet once (single-flight). Never throws: false and `error` when it did not open. */
  start: () => Promise<boolean>;
  /** End the session in this tab. */
  end: () => void;
  /**
   * Call the relay with the token: `fn` gets it, a 401 signs in again once without asking and
   * runs `fn` again. Locked: rejects with `SessionLockedError`, or signs in first with `prompt`.
   */
  run: <T>(fn: (token: string) => Promise<T>, opts?: { prompt?: boolean }) => Promise<T>;
}

/**
 * The private session of `address` with the relay (null: none). Only the connected wallet's own
 * address can have one: for any other address the hook stays `locked` and `start()` resolves
 * false. One store per address, shared by every component, so one wallet prompt serves them all.
 *
 *   const s = useSession(vault.owner);
 *   s.status            // "locked" | "unlocking" | "unlocked"
 *   await s.start();    // one wallet prompt
 *   s.run((token) => relay.vaultOutcomes(vault, token));
 *   s.end();
 */
export function useSession(address: string | null): Session {
  const wallet = useWallet();
  const snap = useSyncExternalStore(subscribe, () => (address ? snapshot(address) : LOCKED));
  const mine = !!address && wallet.address === address;

  const deps = useCallback((): SessionDeps => ({ ...relaySession, sign: (m) => wallet.signMessage(m) }), [wallet]);

  const start = useCallback(async (): Promise<boolean> => {
    if (!address || !mine) return false;
    try {
      await signIn(address, deps());
      return true;
    } catch (e) {
      problems.set(address, sessionProblem(e));
      emit();
      return false;
    }
  }, [address, mine, deps]);

  const end = useCallback(() => {
    if (address) signOut(address);
  }, [address]);

  const run = useCallback(
    <T,>(fn: (token: string) => Promise<T>, opts: { prompt?: boolean } = {}): Promise<T> => {
      if (!address || !mine) return Promise.reject(new SessionLockedError("Connect this address's wallet first."));
      return withSession(address, deps(), fn, opts);
    },
    [address, mine, deps],
  );

  return { ...(mine ? snap : LOCKED), start, end, run };
}

/** The leader's session: `useSession` under its older name, with `signOut` as an alias of `end`. */
export function useLeaderSession(address: string | null) {
  const session = useSession(address);
  return { ...session, signOut: session.end };
}

/** For tests: forget every token and flight. */
export function resetSessionsForTests() {
  memory.clear();
  flights.clear();
  problems.clear();
  emit();
}
