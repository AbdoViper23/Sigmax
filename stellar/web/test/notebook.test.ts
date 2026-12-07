import { createDecipheriv, hkdfSync } from "node:crypto";

import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import {
  decryptNotebook,
  deriveNotebookKey,
  encryptNotebook,
  mergeNotes,
  NotebookKeyError,
  notebookKeyMessage,
  readNote,
  saveNotebook,
  type NotebookApi,
  type SignalNote,
} from "@/lib/notebook";
import { RelayError, type NotebookBlob } from "@/lib/relay";

const wallet = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
const address = wallet.publicKey();

const note = (n: number, over: Partial<SignalNote> = {}): SignalNote => ({
  commitment: n.toString(16).padStart(64, "0"),
  kind: "entry",
  base: "XLM",
  quote: "USDC",
  sizeBps: 1000,
  takeProfit: "0.45",
  stopLoss: "0.3",
  at: 1_700_000_000_000 + n,
  ...over,
});

/** The key from the wallet's signature of the fixed message, as every device derives it. */
const keyOf = async (kp = wallet) => deriveNotebookKey(new Uint8Array(kp.signMessage(notebookKeyMessage(kp.publicKey(), "testnet"))), kp.publicKey());

describe("notebook key", () => {
  it("signs exactly the message the relay documents", () => {
    expect(notebookKeyMessage(address, "testnet")).toBe(
      `Sigmax notebook key v1\nAddress: ${address}\nNetwork: testnet\nSigning this unlocks your private signal notes on Sigmax. It moves no funds. Sign it only in the Sigmax web app.`,
    );
  });

  it("derives a non-extractable key and wipes the signature", async () => {
    const sig = new Uint8Array(wallet.signMessage(notebookKeyMessage(address, "testnet")));
    const key = await deriveNotebookKey(sig, address);
    expect(key.extractable).toBe(false);
    expect(key.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });
    expect(sig.every((b) => b === 0)).toBe(true);
  });
});

describe("notebook sealing", () => {
  it("round-trips the notes under the key from a known signature", async () => {
    const notes = [note(1), note(2, { kind: "close", sizeBps: 10_000, takeProfit: undefined, stopLoss: undefined, entryRef: "ab".repeat(32) })];
    const ciphertext = await encryptNotebook(await keyOf(), notes);
    expect(ciphertext).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(ciphertext.length % 4).toBe(0);
    // A second device: same wallet, same message, same key.
    expect(await decryptNotebook(await keyOf(), ciphertext)).toEqual(notes.map((n) => JSON.parse(JSON.stringify(n))));
  });

  it("matches HKDF-SHA256 and AES-256-GCM as node:crypto computes them", async () => {
    const ciphertext = await encryptNotebook(await keyOf(), [note(7)]);
    const box = JSON.parse(Buffer.from(ciphertext, "base64").toString("utf-8")) as { v: number; iv: string; ct: string };
    expect(box.v).toBe(1);
    const iv = Buffer.from(box.iv, "base64");
    expect(iv).toHaveLength(12);
    const ikm = Buffer.from(wallet.signMessage(notebookKeyMessage(address, "testnet")));
    const key = Buffer.from(hkdfSync("sha256", ikm, Buffer.from("sigmax/notebook/v1"), Buffer.from(address), 32));
    const ct = Buffer.from(box.ct, "base64");
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString("utf-8");
    expect(JSON.parse(plain)).toEqual({ v: 1, notes: [note(7)] });
  });

  it("uses a fresh IV for every write", async () => {
    const key = await keyOf();
    const a = await encryptNotebook(key, [note(1)]);
    const b = await encryptNotebook(key, [note(1)]);
    expect(a).not.toBe(b);
  });

  it("does not open under another wallet's key", async () => {
    const ciphertext = await encryptNotebook(await keyOf(), [note(1)]);
    await expect(decryptNotebook(await keyOf(Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8))), ciphertext)).rejects.toBeInstanceOf(NotebookKeyError);
    await expect(decryptNotebook(await keyOf(), "bm90IGEgbm90ZWJvb2s=")).rejects.toBeInstanceOf(NotebookKeyError);
  });
});

describe("notes", () => {
  it("merges by commitment, newest first, the first list winning a tie", () => {
    const merged = mergeNotes([note(1), note(3, { sizeBps: 500 })], [note(3), note(2)]);
    expect(merged.map((n) => n.at % 10)).toEqual([3, 2, 1]);
    expect(merged[0]!.sizeBps).toBe(500);
  });

  it("drops anything that is not a note, and fields that are not what they claim", () => {
    expect(readNote({ ...note(1), sizeBps: 0 })).toBeNull();
    expect(readNote({ ...note(1), commitment: "xyz" })).toBeNull();
    expect(readNote({ ...note(1), kind: "short" })).toBeNull();
    const cleaned = readNote({ ...note(1), takeProfit: "<b>", stopLoss: 5, extra: "x" })!;
    expect(cleaned.takeProfit).toBeUndefined();
    expect(cleaned.stopLoss).toBeUndefined();
    expect("extra" in cleaned).toBe(false);
  });
});

/** The relay's notebook route in memory: etag-checked writes, 409 with the current etag. */
function fakeRelay() {
  const store: { blob: NotebookBlob; puts: (string | null)[] } = { blob: { ciphertext: null, etag: null, updatedAt: null }, puts: [] };
  let n = 0;
  const write = (ciphertext: string) => {
    store.blob = { ciphertext, etag: (++n).toString(16).padStart(64, "0"), updatedAt: new Date().toISOString() };
    return { etag: store.blob.etag!, updatedAt: store.blob.updatedAt! };
  };
  const api: NotebookApi = {
    get: async () => ({ ...store.blob }),
    put: async (ciphertext, expect) => {
      store.puts.push(expect);
      if (expect !== store.blob.etag) throw new RelayError("the notebook changed since it was read", 409, { error: "changed", etag: store.blob.etag });
      return write(ciphertext);
    },
  };
  return { store, api, write };
}

describe("saving with etags", () => {
  it("writes the first notebook against no etag", async () => {
    const key = await keyOf();
    const { store, api } = fakeRelay();
    const out = await saveNotebook(api, key, [note(1)]);
    expect(store.puts).toEqual([null]);
    expect(out.etag).toBe(store.blob.etag);
    expect(await decryptNotebook(key, store.blob.ciphertext!)).toEqual([note(1)]);
  });

  it("on a conflict, reads the other device's version, merges and writes again", async () => {
    const key = await keyOf();
    const { store, api, write } = fakeRelay();
    // This device read the notebook with note 1.
    const mine = await saveNotebook(api, key, [note(1)]);
    // Another device added note 2 meanwhile.
    write(await encryptNotebook(key, [note(1), note(2)]));
    // This device saves note 3 over the version it read: 409, then a merged write.
    const other = store.blob.etag;
    const out = await saveNotebook(api, key, [note(3)], mine);
    // First write against the version it read (refused), then against the other device's.
    expect(store.puts.slice(1)).toEqual([mine.etag, other]);
    expect(out.etag).toBe(store.blob.etag);
    const saved = await decryptNotebook(key, store.blob.ciphertext!);
    expect(saved.map((x) => x.at % 10)).toEqual([3, 2, 1]);
    expect(out.notes).toEqual(saved);
  });

  it("never writes over a notebook it cannot open", async () => {
    const { store, api, write } = fakeRelay();
    write(await encryptNotebook(await keyOf(Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1))), [note(1)]));
    const before = store.blob.ciphertext;
    await expect(saveNotebook(api, await keyOf(), [note(2)])).rejects.toBeInstanceOf(NotebookKeyError);
    expect(store.blob.ciphertext).toBe(before);
    expect(store.puts).toEqual([]);
  });

  it("stops after a few conflicts in a row", async () => {
    const key = await keyOf();
    let gets = 0;
    const api: NotebookApi = {
      get: async () => ({ ciphertext: null, etag: (++gets).toString(16).padStart(64, "0"), updatedAt: null }),
      put: async () => Promise.reject(new RelayError("changed", 409, { etag: null })),
    };
    await expect(saveNotebook(api, key, [note(1)])).rejects.toMatchObject({ status: 409 });
    expect(gets).toBe(4);
  });

  it("passes a 403 (the relay does not know the leader yet) to the caller, which keeps the note local", async () => {
    const key = await keyOf();
    const api: NotebookApi = { get: async () => ({ ciphertext: null, etag: null, updatedAt: null }), put: async () => Promise.reject(new RelayError("not a leader", 403)) };
    await expect(saveNotebook(api, key, [note(1)])).rejects.toMatchObject({ status: 403 });
  });
});
