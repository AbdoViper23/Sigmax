/**
 * The leader's private session with the relay: one wallet signature proves the connected wallet
 * controls the leader's address, and the relay hands back a short-lived token for the routes only
 * that leader may read (its open trades, its encrypted notebook, every amount of its own signal
 * runs). It moves no funds and signs no transaction.
 *
 *   POST /leaders/:address/session/challenge -> { message, expiresAt }
 *   sign `message` with the wallet (SEP-53 `signMessage`), checked here before it is sent
 *   POST /leaders/:address/session { message, signature } -> { token, expiresAt }
 *
 * The app signs a relay-issued message only when its first line is exactly `Sigmax leader session`
 * and it names the connected address (`isSessionChallenge`). Any other text is refused before the
 * wallet is asked: a relay that sent the notebook key message (`lib/notebook.ts`) as a "challenge"
 * would otherwise obtain the key to the leader's private notes.
 *
 * The token lives in memory and in this tab's sessionStorage (it survives a reload, not a new tab),
 * for 12 hours at most. A relay restart forgets every token: the first 401 signs in again once,
 * without asking first; a second 401 ends the session and the page asks the leader again.
 * Sign-in is single-flight per address, so several readers never raise several wallet prompts.
 */

import { useCallback, useSyncExternalStore } from "react";

import { errorMessage } from "./format";
import { relay, RelayError, type SessionChallenge, type SessionToken } from "./relay";
import { WalletError } from "./wallet/adapter";
import { useWallet } from "./wallet/context";

/** First line of every challenge the relay issues (`stellar/agent/src/session.ts`). */
export const CHALLENGE_HEADER = "Sigmax leader session";

/**
 * True when `message` is a session challenge for `address`: its first line is exactly
 * `CHALLENGE_HEADER` and its second names the address. Everything else is refused unsigned.
 */
export function isSessionChallenge(message: unknown, address: string): message is string {
  if (typeof message !== "string" || message.length > 2_000) return false;
  const lines = message.split("\n");
  return lines[0] === CHALLENGE_HEADER && lines[1] === `Address: ${address}`;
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

/** The leader's live token, or null. Reads this tab's sessionStorage once after a reload. */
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

// Disconnecting ends the leader's private session in this tab.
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
  open: (address: string, message: string, signature: string) => Promise<SessionToken>;
  /** The wallet's SEP-53 signature of `message`, standard base64. */
  sign: (message: string) => Promise<string>;
}

/** The relay's half of `SessionDeps`. */
export const relaySession = {
  challenge: (address: string) => relay.sessionChallenge(address),
  open: (address: string, message: string, signature: string) => relay.openSession(address, message, signature),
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
    const { message } = await deps.challenge(address);
    if (!isSessionChallenge(message, address)) throw new ForeignMessageError();
    const signature = await deps.sign(message);
    const opened = await deps.open(address, message, signature);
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
 * Run `fn` with the leader's token. No token: sign in first when `prompt`, otherwise throw
 * `SessionLockedError`. A 401 (the relay restarted, or the token expired) signs in again once,
 * without asking, and runs `fn` again; a second 401 ends the session and throws
 * `SessionLockedError`, so the page asks the leader.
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

/** A sign-in failure in words for the leader. */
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
  /** The last failure, written for the leader; null when none. */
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

/**
 * The leader's session for `address` (the connected wallet's own address; null: none). `start()`
 * asks the wallet once and never throws (problems land in `error`). `run(fn)` calls the relay with
 * the token, signing in again once on a 401.
 */
export function useLeaderSession(address: string | null) {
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

  const run = useCallback(
    <T,>(fn: (token: string) => Promise<T>, opts: { prompt?: boolean } = {}): Promise<T> => {
      if (!address || !mine) return Promise.reject(new SessionLockedError("Connect the leader's wallet first."));
      return withSession(address, deps(), fn, opts);
    },
    [address, mine, deps],
  );

  return { ...(mine ? snap : LOCKED), start, run, signOut: () => address && signOut(address) };
}

/** For tests: forget every token and flight. */
export function resetSessionsForTests() {
  memory.clear();
  flights.clear();
  problems.clear();
  emit();
}
