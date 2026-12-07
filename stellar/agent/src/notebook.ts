/**
 * Leader notebooks: one opaque, browser-encrypted blob per leader, so a leader's own signal details
 * (pair, size, take-profit, stop-loss, kind, reference) follow it to any device with its wallet.
 * The relay stores bytes it cannot read: it never sees a key or plaintext (see `session.ts` for
 * the message the key is derived from).
 *
 *   GET /leaders/:address/notebook  (leader session)  -> { ciphertext, etag, updatedAt }, all null when none
 *   PUT /leaders/:address/notebook  (leader session)  { ciphertext, expect? } -> { etag, updatedAt }
 *
 * `ciphertext` is standard base64 of at most 256 KiB of bytes. `etag` is the hex sha256 of those
 * bytes. `expect`, when given, is the etag the writer last read (null: "there was none"); a write
 * against another one answers 409 with the current etag, so two devices do not overwrite each
 * other unseen.
 *
 * Storage: `<dir>/<address>.json`, one file per leader, written to a temporary file in the same
 * directory and renamed over the old one (a crash leaves the previous file whole), mode 0600. File
 * names are only ever validated `G...` addresses. At most `maxNotebooks` leaders keep one.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { StrKey } from "@stellar/stellar-sdk";

export const MAX_NOTEBOOK_BYTES = 256 * 1024;

export interface Notebook {
  ciphertext: string | null;
  etag: string | null;
  updatedAt: string | null;
}

export type PutResult =
  | { ok: true; etag: string; updatedAt: string }
  | { ok: false; status: number; error: string; etag?: string | null };

interface Stored {
  ciphertext: string;
  etag: string;
  updatedAt: string;
}

export class Notebooks {
  private readonly memory = new Map<string, Stored>();
  private known: Set<string> | undefined;
  private queue = new Map<string, Promise<unknown>>();
  private readonly maxNotebooks: number;
  private readonly now: () => number;

  /** `dir` absent: kept in memory only (tests). */
  constructor(
    private readonly dir?: string,
    opts: { maxNotebooks?: number; now?: () => number } = {},
  ) {
    this.maxNotebooks = opts.maxNotebooks ?? 2_000;
    this.now = opts.now ?? Date.now;
  }

  async get(address: string): Promise<Notebook> {
    const s = await this.read(address);
    return s ? { ciphertext: s.ciphertext, etag: s.etag, updatedAt: s.updatedAt } : { ciphertext: null, etag: null, updatedAt: null };
  }

  /** Store `ciphertext` for `address`; writes of one address never overlap. */
  put(address: string, ciphertext: unknown, expect?: unknown): Promise<PutResult> {
    const run = (this.queue.get(address) ?? Promise.resolve()).then(() => this.write(address, ciphertext, expect));
    const tail = run.catch(() => undefined);
    this.queue.set(address, tail);
    void tail.then(() => {
      if (this.queue.get(address) === tail) this.queue.delete(address);
    });
    return run;
  }

  private async write(address: string, ciphertext: unknown, expect: unknown): Promise<PutResult> {
    if (!StrKey.isValidEd25519PublicKey(address)) return { ok: false, status: 400, error: "not a G... account address" };
    if (typeof ciphertext !== "string" || ciphertext.length === 0) return { ok: false, status: 400, error: "ciphertext (base64) is required" };
    if (ciphertext.length > Math.ceil(MAX_NOTEBOOK_BYTES / 3) * 4) return { ok: false, status: 413, error: "the notebook is larger than 256 KiB" };
    if (ciphertext.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(ciphertext)) return { ok: false, status: 400, error: "ciphertext must be standard base64" };
    const bytes = Buffer.from(ciphertext, "base64");
    if (bytes.length > MAX_NOTEBOOK_BYTES) return { ok: false, status: 413, error: "the notebook is larger than 256 KiB" };
    if (expect !== undefined && expect !== null && (typeof expect !== "string" || !/^[0-9a-f]{64}$/.test(expect))) {
      return { ok: false, status: 400, error: "expect must be an etag (64 hex) or null" };
    }
    const current = await this.read(address);
    if (expect !== undefined && (current?.etag ?? null) !== expect) {
      return { ok: false, status: 409, error: "the notebook changed since it was read", etag: current?.etag ?? null };
    }
    const known = await this.names();
    if (!current && !known.has(address) && known.size >= this.maxNotebooks) return { ok: false, status: 507, error: "the relay keeps no more notebooks" };
    const stored: Stored = {
      ciphertext,
      etag: createHash("sha256").update(bytes).digest("hex"),
      updatedAt: new Date(this.now()).toISOString(),
    };
    if (this.dir) {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = join(this.dir, `${address}.json`);
      const tmp = join(this.dir, `.${address}.${process.pid}.tmp`);
      await writeFile(tmp, JSON.stringify(stored), { mode: 0o600 });
      await rename(tmp, file);
    } else this.memory.set(address, stored);
    known.add(address);
    return { ok: true, etag: stored.etag, updatedAt: stored.updatedAt };
  }

  private async read(address: string): Promise<Stored | undefined> {
    if (!StrKey.isValidEd25519PublicKey(address)) return undefined;
    if (!this.dir) return this.memory.get(address);
    try {
      const s = JSON.parse(await readFile(join(this.dir, `${address}.json`), "utf-8")) as Partial<Stored>;
      if (typeof s.ciphertext !== "string" || typeof s.etag !== "string" || typeof s.updatedAt !== "string") return undefined;
      return s as Stored;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  }

  /** Addresses with a notebook, read from the directory once. */
  private async names(): Promise<Set<string>> {
    if (this.known) return this.known;
    const out = new Set<string>(this.memory.keys());
    if (this.dir) {
      try {
        for (const f of await readdir(this.dir)) {
          const a = f.endsWith(".json") ? f.slice(0, -5) : "";
          if (StrKey.isValidEd25519PublicKey(a)) out.add(a);
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    this.known = out;
    return out;
  }
}
