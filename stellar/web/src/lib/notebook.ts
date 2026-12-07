/**
 * The leader's private notebook: the full details of each signal the leader sent (kind, pair,
 * size, take-profit, stop-loss, close reference, commitment, time), which the chain never holds.
 * Only the leader can read them, on any device with the same wallet.
 *
 * Key. The wallet signs one fixed message (`notebookKeyMessage`, SEP-53). ed25519 signatures are
 * deterministic, so every device derives the same key:
 *   key = HKDF-SHA256(ikm = the 64-byte signature, salt = "sigmax/notebook/v1", info = address)
 * imported as a non-extractable AES-256-GCM key. It lives in this module's memory only: never in
 * storage, never sent, never logged. The signature is wiped once the key is made.
 *
 * Ciphertext. The notes as JSON (`NotebookDoc`), sealed with AES-256-GCM under a random 12-byte IV
 * per write, stored as `{v: 1, iv, ct}` (base64 fields), that JSON as UTF-8, then standard base64:
 * the relay's `PUT /leaders/:address/notebook` body. The relay keeps bytes it cannot read.
 *
 * Saving merges by commitment and writes with the etag last read; a 409 (another device wrote
 * meanwhile) reads, decrypts, merges and writes again, a few times at most. Notes the relay does
 * not hold yet (the leader declined the key signature, the relay does not know the leader until
 * its first signal is indexed, or it was unreachable) stay in this browser's localStorage
 * (`sigmax.notes.<address>`), and leave it once they are in the notebook.
 */

import { useCallback, useSyncExternalStore } from "react";

import { deployment } from "./deployment";
import { errorMessage } from "./format";
import { relay, RelayError, type NotebookBlob } from "./relay";
import { SessionLockedError, signOut, useLeaderSession, WALLET_DISCONNECT_EVENT } from "./session";
import { WalletError } from "./wallet/adapter";
import { useWallet } from "./wallet/context";
import { base64ToBytes, bytesToBase64, signatureBytes } from "./wallet/signature";

// -- the key ---------------------------------------------------------------------------------------

/** First line of the key message; never a session challenge's (`lib/session.ts`). */
export const NOTEBOOK_HEADER = "Sigmax notebook key v1";

/**
 * The exact message the wallet signs for the key: fixed per address and network, with no nonce or
 * time, so the signature (and the key) is the same on every device. Built here, never taken from
 * the relay. Lines joined by `\n`, none after the last.
 */
export function notebookKeyMessage(address: string, network: string = deployment.network): string {
  return [
    NOTEBOOK_HEADER,
    `Address: ${address}`,
    `Network: ${network}`,
    "Signing this unlocks your private signal notes on Sigmax. It moves no funds. Sign it only in the Sigmax web app.",
  ].join("\n");
}

const utf8 = new TextEncoder();
const SALT = utf8.encode("sigmax/notebook/v1");

/** The notebook key from the wallet's 64-byte signature of `notebookKeyMessage(address)`. Wipes `signature`. */
export async function deriveNotebookKey(signature: Uint8Array, address: string): Promise<CryptoKey> {
  if (signature.length !== 64) throw new Error("A notebook key needs the 64-byte signature.");
  try {
    const ikm = await crypto.subtle.importKey("raw", signature as BufferSource, "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: SALT, info: utf8.encode(address) },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    signature.fill(0);
  }
}

// -- the notes -------------------------------------------------------------------------------------

/** One signal's private details, as the leader sent it. */
export interface SignalNote {
  /** The signal's commitment (hex): its id on the relay and in the Signal Registry. */
  commitment: string;
  kind: "entry" | "close";
  /** Asset traded and funding asset, as symbols ("XLM", "USDC"). */
  base: string;
  quote: string;
  /** Entry: share of each vault's funding asset to spend; close: share of its asset to sell. */
  sizeBps: number;
  /** Entry only, as typed (quote per base); absent when not set. */
  takeProfit?: string;
  stopLoss?: string;
  /** Close only: the 32-byte reference it carried (hex). */
  entryRef?: string;
  /** Milliseconds since the epoch, when it was committed. */
  at: number;
  commitTx?: string;
}

export interface NotebookDoc {
  v: 1;
  notes: SignalNote[];
}

/** Most notes kept: well under the relay's 256 KiB once sealed. Older ones drop off first. */
export const NOTES_LIMIT = 500;

const HEX64 = /^[0-9a-f]{64}$/;
const isPrice = (v: unknown) => typeof v === "string" && v.length <= 32 && /^\d+(\.\d+)?$/.test(v);

/** A note when `v` has the shape, else null (anything unreadable is dropped, never guessed). */
export function readNote(v: unknown): SignalNote | null {
  if (!v || typeof v !== "object") return null;
  const n = v as Record<string, unknown>;
  if (typeof n.commitment !== "string" || !HEX64.test(n.commitment)) return null;
  if (n.kind !== "entry" && n.kind !== "close") return null;
  if (typeof n.base !== "string" || typeof n.quote !== "string" || n.base.length > 12 || n.quote.length > 12) return null;
  if (typeof n.sizeBps !== "number" || !Number.isInteger(n.sizeBps) || n.sizeBps < 1 || n.sizeBps > 10_000) return null;
  if (typeof n.at !== "number" || !Number.isFinite(n.at)) return null;
  const note: SignalNote = { commitment: n.commitment, kind: n.kind, base: n.base, quote: n.quote, sizeBps: n.sizeBps, at: n.at };
  if (isPrice(n.takeProfit)) note.takeProfit = n.takeProfit as string;
  if (isPrice(n.stopLoss)) note.stopLoss = n.stopLoss as string;
  if (typeof n.entryRef === "string" && HEX64.test(n.entryRef)) note.entryRef = n.entryRef;
  if (typeof n.commitTx === "string" && HEX64.test(n.commitTx)) note.commitTx = n.commitTx;
  return note;
}

/** Every note of `a` and `b`, one per commitment (the first list wins a tie), newest first, at most `NOTES_LIMIT`. */
export function mergeNotes(a: readonly SignalNote[], b: readonly SignalNote[]): SignalNote[] {
  const by = new Map<string, SignalNote>();
  for (const n of [...a, ...b]) if (!by.has(n.commitment)) by.set(n.commitment, n);
  return [...by.values()].sort((x, y) => y.at - x.at).slice(0, NOTES_LIMIT);
}

// -- sealing ---------------------------------------------------------------------------------------

/** The notes sealed under `key`: standard base64, ready for the relay's PUT. */
export async function encryptNotebook(key: CryptoKey, notes: readonly SignalNote[]): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const doc: NotebookDoc = { v: 1, notes: [...notes] };
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, utf8.encode(JSON.stringify(doc))));
  return bytesToBase64(utf8.encode(JSON.stringify({ v: 1, iv: bytesToBase64(iv), ct: bytesToBase64(ct) })));
}

/** Thrown when the notebook does not open with this key (another wallet's, or damaged). */
export class NotebookKeyError extends Error {
  constructor() {
    super("Your notebook could not be opened with this wallet's key. Nothing was changed.");
    this.name = "NotebookKeyError";
  }
}

/** The notes in `ciphertext`; throws `NotebookKeyError` when it does not open under `key`. */
export async function decryptNotebook(key: CryptoKey, ciphertext: string): Promise<SignalNote[]> {
  let plain: ArrayBuffer;
  try {
    const box = JSON.parse(new TextDecoder().decode(base64ToBytes(ciphertext))) as { v?: unknown; iv?: unknown; ct?: unknown };
    if (box.v !== 1 || typeof box.iv !== "string" || typeof box.ct !== "string") throw new Error("shape");
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64ToBytes(box.iv) as BufferSource }, key, base64ToBytes(box.ct) as BufferSource);
  } catch {
    throw new NotebookKeyError();
  }
  const doc = JSON.parse(new TextDecoder().decode(plain)) as Partial<NotebookDoc>;
  return Array.isArray(doc.notes) ? doc.notes.flatMap((n) => readNote(n) ?? []) : [];
}

// -- the relay round trip ----------------------------------------------------------------------------

/** What saving needs from the relay, with the token already bound. */
export interface NotebookApi {
  get: () => Promise<NotebookBlob>;
  put: (ciphertext: string, expect: string | null) => Promise<{ etag: string; updatedAt: string }>;
}

/** The notebook as last read: its notes and the etag to write over. */
export interface NotebookState {
  notes: SignalNote[];
  etag: string | null;
}

/** Read and open the notebook. */
export async function loadNotebook(api: NotebookApi, key: CryptoKey): Promise<NotebookState> {
  const blob = await api.get();
  return { notes: blob.ciphertext ? await decryptNotebook(key, blob.ciphertext) : [], etag: blob.etag };
}

const MAX_WRITES = 4;

/**
 * Add `add` to the notebook. Writes over `known` (the version last read) when given; when the
 * relay answers 409, reads the current version, merges and writes again (at most `MAX_WRITES`
 * writes). Never writes over a notebook it could not open.
 */
export async function saveNotebook(api: NotebookApi, key: CryptoKey, add: readonly SignalNote[], known?: NotebookState): Promise<NotebookState> {
  let base = known ?? (await loadNotebook(api, key));
  for (let i = 0; ; i++) {
    const notes = mergeNotes(base.notes, add);
    try {
      const out = await api.put(await encryptNotebook(key, notes), base.etag);
      return { notes, etag: out.etag };
    } catch (e) {
      if (!(e instanceof RelayError && e.status === 409) || i + 1 >= MAX_WRITES) throw e;
      base = await loadNotebook(api, key);
    }
  }
}

// -- this browser only -----------------------------------------------------------------------------

const localKey = (address: string) => `sigmax.notes.${address}`;

/** Notes kept in this browser only (not in the notebook yet). */
export function loadLocalNotes(address: string): SignalNote[] {
  try {
    const v = JSON.parse(localStorage.getItem(localKey(address)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.flatMap((n) => readNote(n) ?? []) : [];
  } catch {
    return [];
  }
}

function saveLocalNotes(address: string, notes: SignalNote[]) {
  try {
    if (notes.length) localStorage.setItem(localKey(address), JSON.stringify(notes.slice(0, NOTES_LIMIT)));
    else localStorage.removeItem(localKey(address));
  } catch {
    // Storage unavailable: the note lives in this page's memory until it reaches the notebook.
  }
}

// -- the store and the hook --------------------------------------------------------------------------

/**
 * `locked`: the key is not in memory. `unlocking`: waiting for the wallet or the relay. `open`:
 * the notebook is read and every new note is saved to it.
 */
export type NotebookStatus = "locked" | "unlocking" | "open";

/**
 * Why notes are only in this browser, when they are: the leader declined the key signature, the
 * relay does not know the leader yet, the relay could not be reached or refused, the notebook is
 * locked, or it could not be opened (the wallet failed, or the notebook did not open with its key).
 */
export type LocalReason = "declined" | "not-indexed" | "relay" | "locked" | "failed" | null;

export interface NotebookSnapshot {
  status: NotebookStatus;
  /** Every known note by commitment: the notebook's (when open) and this browser's. */
  notes: ReadonlyMap<string, SignalNote>;
  /** Notes held in this browser only. */
  localOnly: number;
  /** Their commitments. */
  localCommitments: ReadonlySet<string>;
  /** Why they are not in the notebook yet; null when none are. */
  localReason: LocalReason;
  /** A note is being written to the notebook. */
  saving: boolean;
  /** The last problem, written for the leader. */
  error: string | null;
}

interface Book {
  status: NotebookStatus;
  key: CryptoKey | null;
  remote: NotebookState | null;
  /** This browser's notes, mirrored from localStorage plus any that could not be stored. */
  local: SignalNote[];
  declined: boolean;
  localReason: LocalReason;
  saving: boolean;
  error: string | null;
  flight: Promise<boolean> | null;
  snap: NotebookSnapshot | null;
}

const books = new Map<string, Book>();
const listeners = new Set<() => void>();
const declinedKey = (address: string) => `sigmax.notebook.declined.${address}`;

function book(address: string): Book {
  let b = books.get(address);
  if (!b) {
    let declined = false;
    try {
      declined = sessionStorage.getItem(declinedKey(address)) === "1";
    } catch {
      // ignore
    }
    const local = loadLocalNotes(address);
    b = { status: "locked", key: null, remote: null, local, declined, localReason: local.length ? (declined ? "declined" : "locked") : null, saving: false, error: null, flight: null, snap: null };
    books.set(address, b);
  }
  return b;
}

function update(address: string, patch: Partial<Book>) {
  const b = book(address);
  Object.assign(b, patch, { snap: null });
  for (const l of listeners) l();
}

function snapshotOf(address: string): NotebookSnapshot {
  const b = book(address);
  if (!b.snap) {
    const notes = new Map<string, SignalNote>();
    for (const n of mergeNotes(b.remote?.notes ?? [], b.local)) notes.set(n.commitment, n);
    b.snap = { status: b.status, notes, localOnly: b.local.length, localCommitments: new Set(b.local.map((n) => n.commitment)), localReason: b.local.length ? b.localReason : null, saving: b.saving, error: b.error };
  }
  return b.snap;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function rememberLocal(address: string, note: SignalNote) {
  const local = mergeNotes([note], book(address).local);
  saveLocalNotes(address, local);
  update(address, { local });
}

function dropLocal(address: string, commitments: Set<string>) {
  const local = book(address).local.filter((n) => !commitments.has(n.commitment));
  saveLocalNotes(address, local);
  update(address, { local });
}

function localReasonOf(e: unknown): LocalReason {
  if (e instanceof RelayError) return e.status === 403 ? "not-indexed" : "relay";
  if (e instanceof SessionLockedError) return "locked";
  return "failed";
}

/**
 * Forget the key and the decrypted notes in memory. This browser's own notes stay in storage, but
 * the studio shows no detail at all while the leader's session is locked (after Lock, or in a new
 * tab), those kept here included.
 */
export function lockNotebook(address: string) {
  const b = books.get(address);
  if (!b) return;
  update(address, { status: "locked", key: null, remote: null, error: null, localReason: b.local.length ? "locked" : null });
}

/** Lock everything private of the leader in this tab: the session and the notebook. */
export function lockLeader(address: string) {
  signOut(address);
  lockNotebook(address);
}

// Disconnecting the wallet locks the notebook too.
if (typeof window !== "undefined") {
  window.addEventListener(WALLET_DISCONNECT_EVENT, (e) => {
    const address = (e as CustomEvent<unknown>).detail;
    if (typeof address === "string") lockNotebook(address);
  });
}

/** A notebook problem in words for the leader. */
export function notebookProblem(e: unknown): string {
  if (e instanceof WalletError && e.code === "rejected") return "You declined the notebook signature. Your signal details stay in this browser only.";
  if (e instanceof NotebookKeyError || e instanceof SessionLockedError) return e.message;
  if (e instanceof RelayError) {
    if (e.status === 0) return "The Sigmax relay did not answer, so your notebook could not be reached. Your details are kept in this browser meanwhile.";
    if (e.status === 403) return "The relay keeps a notebook once your first signal is indexed. Your details are kept in this browser until then.";
    if (e.status === 429) return "Too many notebook writes in a minute. Your details are kept in this browser and saved on the next try.";
    if (e.status === 413) return "Your notebook is full. Your newest details are kept in this browser.";
    return `The relay did not take your notebook: ${e.message}`;
  }
  return errorMessage(e);
}

/**
 * The leader's notebook for `address`. Shared by every component of the page (one store per
 * address, so one key and one set of prompts). `unlock()` asks for the key signature (and the
 * session, when there is none); `record(note)` keeps a note and saves it to the notebook when it
 * is open, asking once per tab when it is not; `sync()` retries notes kept in this browser.
 */
export function useNotebook(address: string | null) {
  const wallet = useWallet();
  const session = useLeaderSession(address);
  const mine = !!address && wallet.address === address;
  const snap = useSyncExternalStore(subscribe, () => (address && mine ? snapshotOf(address) : EMPTY));
  const { run } = session;

  const api = useCallback(
    (prompt: boolean): NotebookApi => ({
      get: () => run((token) => relay.notebook(address!, { token }), { prompt }),
      put: (ciphertext, expect) => run((token) => relay.putNotebook(address!, ciphertext, expect, { token }), { prompt }),
    }),
    [address, run],
  );

  /** Write this browser's notes to the open notebook. */
  const flush = useCallback(
    async (prompt: boolean): Promise<void> => {
      if (!address) return;
      const b = book(address);
      if (!b.key || !b.local.length) return;
      const pending = [...b.local];
      update(address, { saving: true });
      try {
        const remote = await saveNotebook(api(prompt), b.key, pending, b.remote ?? undefined);
        update(address, { remote, saving: false, error: null, localReason: null });
        dropLocal(address, new Set(pending.map((n) => n.commitment)));
      } catch (e) {
        update(address, { saving: false, localReason: localReasonOf(e), error: e instanceof RelayError && e.status === 403 ? null : notebookProblem(e) });
      }
    },
    [address, api],
  );

  /** Ask for the key signature, open the notebook, then save this browser's notes to it. True when open. */
  const unlock = useCallback((): Promise<boolean> => {
    if (!address || !mine) return Promise.resolve(false);
    const b = book(address);
    if (b.status === "open") return flush(true).then(() => true);
    if (b.flight) return b.flight;
    const flight = (async () => {
      update(address, { status: "unlocking", error: null });
      try {
        const message = notebookKeyMessage(address);
        // `signMessage` checks the signature against the address before handing it back.
        const raw = signatureBytes(await wallet.signMessage(message));
        if (!raw) throw new Error("The wallet's signature could not be read.");
        const key = await deriveNotebookKey(raw, address);
        const remote = await loadNotebook(api(true), key);
        try {
          sessionStorage.removeItem(declinedKey(address));
        } catch {
          // ignore
        }
        update(address, { status: "open", key, remote, declined: false });
        await flush(true);
        return true;
      } catch (e) {
        const declined = e instanceof WalletError && e.code === "rejected";
        if (declined) {
          try {
            sessionStorage.setItem(declinedKey(address), "1");
          } catch {
            // ignore
          }
        }
        update(address, {
          status: "locked",
          key: null,
          remote: null,
          declined: declined || book(address).declined,
          localReason: declined ? "declined" : localReasonOf(e),
          error: notebookProblem(e),
        });
        return false;
      } finally {
        update(address, { flight: null });
      }
    })();
    update(address, { flight });
    return flight;
  }, [address, mine, wallet, api, flush]);

  /**
   * Keep a sent signal's details: in this browser at once, then in the notebook. When the notebook
   * is locked and the leader has not declined it in this tab, the wallet is asked once.
   */
  const record = useCallback(
    async (note: SignalNote): Promise<void> => {
      if (!address || !mine) return;
      rememberLocal(address, note);
      const b = book(address);
      if (b.status === "open") return flush(true);
      if (b.declined) return update(address, { localReason: "declined" });
      // An unlock already under way may have saved before this note arrived: save what is left.
      if (await unlock()) await flush(true);
    },
    [address, mine, flush, unlock],
  );

  /** Retry notes kept in this browser (for example once the relay has indexed the first signal). */
  const sync = useCallback(() => (address && book(address).status === "open" ? flush(false) : Promise.resolve()), [address, flush]);

  return { ...snap, unlock, record, sync };
}

const EMPTY: NotebookSnapshot = { status: "locked", notes: new Map(), localOnly: 0, localCommitments: new Set(), localReason: null, saving: false, error: null };

/** For tests: forget every key and note in memory. */
export function resetNotebooksForTests() {
  books.clear();
}
