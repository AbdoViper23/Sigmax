/**
 * Approved leaders and applications to lead. Sigmax lists, and relays the signals of, only the
 * leaders the admin approved; anyone with a wallet applies from the web app and the admin decides.
 *
 *   GET  /roles/:address              (public)              -> { address, leader, admin }
 *   POST /applications                (applicant's session) { name, contact, style } -> 201 Application
 *   GET  /applications/:address       (that address's session) -> Application | null
 *   GET  /admin/applications          (admin's session)     -> { pending, decided, approved }
 *   POST /admin/leaders/:address      (admin's session)     { action } -> { approved }
 *
 * The list is not fund-protecting: each vault names its own leader on-chain, and the vault decides
 * every swap. It only keeps unapproved leaders out of the directory and keeps the relay from
 * running their signals (`relay.ts`).
 *
 * Applications hold personal data (a name and an X or Telegram link): they are never put on-chain
 * or in a public answer, only the applicant's own session and the admin's read them, and the log
 * names an address and an action, never a field.
 *
 * Rules. `name` 1 to 60 characters, `style` 1 to 280, `contact` an `https://` link on `x.com`,
 * `twitter.com` or `t.me` (exactly those hosts, no user or port), at most 200 characters; every
 * field trimmed and well-formed, with a visible character; control, format (zero-width, direction
 * marks and overrides, byte-order mark) and blank-filler characters refused. One application per
 * address: a second one while it is pending, or from an approved leader, is refused (409); a
 * rejected address may apply again 7 days after the decision, and its rejection is then forgotten
 * (pruned at the next write). At most 500 are pending at once; the HTTP layer also limits new
 * applications per remote address (`apply`'s `admit`).
 *
 * Decisions. `approve` adds the address to the list, with or without an application (an
 * application it has is marked approved). `reject` needs a pending application. `remove` takes an
 * approved address off the list; its application, if any, is marked rejected as of then, so it
 * may apply again 7 days later.
 *
 * Storage: one JSON file `{ approved, applications }`, written to a temporary file in the same
 * directory and renamed over the old one (a crash leaves the previous file whole), mode 0600 in a
 * directory created 0700, as `notebook.ts` does. Writes go one at a time; a write that fails
 * changes nothing and answers 500 "could not save; try again". The seed applies only
 * when the file does not exist, and is written at once. A file that cannot be parsed is moved
 * aside (`<file>.corrupt-<ms>`) and the book starts from the seed.
 */

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { StrKey } from "@stellar/stellar-sdk";

export type ApplicationStatus = "pending" | "approved" | "rejected";

export interface Application {
  address: string;
  name: string;
  contact: string;
  style: string;
  status: ApplicationStatus;
  /** ISO-8601. */
  createdAt: string;
  /** ISO-8601; null while pending. */
  decidedAt: string | null;
}

export type Decision = "approve" | "reject" | "remove";

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

export interface LeaderBookOptions {
  /** Approved leaders when the file does not exist yet. */
  seed?: string[];
  /** The one address that decides. */
  admin: string;
  now?: () => number;
  log?: (line: string) => void;
}

export const MAX_PENDING = 500;
export const REAPPLY_AFTER_MS = 7 * 24 * 3_600_000;
const CONTACT_HOSTS: ReadonlySet<string> = new Set(["x.com", "twitter.com", "t.me"]);
/**
 * Control and format characters (zero-width spaces and joiners, direction marks and overrides, the
 * byte-order mark, the soft hyphen), line and paragraph separators, and the blank fillers that
 * render as nothing.
 */
const FORBIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029\u115f\u1160\u2800\u3164\uffa0]/u;
/** At least one character a reader can see. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
/** A lone surrogate: a string that is not well-formed UTF-16. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const DECISIONS: ReadonlySet<string> = new Set(["approve", "reject", "remove"]);
const SAVE_FAILED = "could not save; try again";

interface State {
  /** In approval order. */
  approved: Set<string>;
  applications: Map<string, Application>;
}

/** What a change answers, and the line logged once it is saved. */
type Change<T> = { result: Result<T>; note?: string };

const isAddress = (a: unknown): a is string => typeof a === "string" && StrKey.isValidEd25519PublicKey(a);
const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

export class LeaderBook {
  private state: State;
  private readonly seed: string[];
  private readonly admin: string;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private queue: Promise<unknown> = Promise.resolve();

  /** `file` absent: kept in memory only (tests). */
  constructor(
    private readonly file: string | undefined,
    opts: LeaderBookOptions,
  ) {
    if (!isAddress(opts.admin)) throw new Error("the admin must be a G... account address");
    for (const a of opts.seed ?? []) if (!isAddress(a)) throw new Error(`seed entry ${JSON.stringify(a)} is not a G... account address`);
    this.seed = [...new Set(opts.seed ?? [])];
    this.admin = opts.admin;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.state = this.seeded();
  }

  /** Read the file; a missing one starts from the seed (and is written), a corrupt one too. */
  async load(): Promise<void> {
    if (!this.file) return;
    let text: string;
    try {
      text = await readFile(this.file, "utf-8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      this.state = this.seeded();
      await this.enqueue(() => this.persist(this.state));
      this.log(`leaders file ${this.file}: new, ${this.seed.length} seeded`);
      return;
    }
    const parsed = parseState(text);
    if (parsed) {
      this.state = parsed;
      this.log(`leaders file ${this.file}: ${parsed.approved.size} approved, ${parsed.applications.size} applications`);
      return;
    }
    // Never log the contents or the parser's message: it quotes the file.
    const aside = `${this.file}.corrupt-${this.now()}`;
    await rename(this.file, aside);
    this.state = this.seeded();
    await this.enqueue(() => this.persist(this.state));
    this.log(`leaders file ${this.file} could not be read; moved to ${aside}, starting from the seed (${this.seed.length})`);
  }

  isApproved(address: string): boolean {
    return this.state.approved.has(address);
  }

  isAdmin(address: string): boolean {
    return address === this.admin;
  }

  approved(): string[] {
    return [...this.state.approved];
  }

  applicationOf(address: string): Application | null {
    const a = this.state.applications.get(address);
    return a && !this.expired(a) ? { ...a } : null;
  }

  /** Pending oldest first; decided newest decision first. Rejections past their lock are gone. */
  list(): { pending: Application[]; decided: Application[]; approved: string[] } {
    const all = [...this.state.applications.values()].filter((a) => !this.expired(a)).map((a) => ({ ...a }));
    return {
      pending: all.filter((a) => a.status === "pending").sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.address.localeCompare(b.address)),
      decided: all.filter((a) => a.status !== "pending").sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? "") || a.address.localeCompare(b.address)),
      approved: this.approved(),
    };
  }

  /**
   * File `address`'s application to lead. `admit`, when given, is asked once the application is
   * known to be valid and new, just before it is stored (a rate limit): false answers 429.
   */
  apply(address: string, body: unknown, admit?: () => boolean): Promise<Result<Application>> {
    return this.mutate((next) => {
      if (!isAddress(address)) return { result: fail(400, "not a G... account address") };
      const fields = validate(body);
      if (!fields.ok) return { result: fields };
      if (next.approved.has(address)) return { result: fail(409, "this address is already an approved leader") };
      const current = next.applications.get(address);
      if (current?.status === "pending") return { result: fail(409, "an application from this address is already waiting") };
      if (current?.status === "rejected" && current.decidedAt !== null) {
        const again = Date.parse(current.decidedAt) + REAPPLY_AFTER_MS;
        if (this.now() < again) return { result: fail(409, `this address may apply again from ${new Date(again).toISOString()}`) };
      }
      let pending = 0;
      for (const a of next.applications.values()) if (a.status === "pending") pending++;
      if (pending >= MAX_PENDING) return { result: fail(429, "too many applications are waiting; try again later") };
      if (admit && !admit()) return { result: fail(429, "too many applications from this address; try again later") };
      const application: Application = { address, ...fields.value, status: "pending", createdAt: new Date(this.now()).toISOString(), decidedAt: null };
      next.applications.set(address, application);
      return { result: { ok: true, value: { ...application } }, note: `leaders: application from ${address}` };
    });
  }

  /** The admin's decision on `address`; answers the approved list after it. */
  decide(address: string, action: Decision): Promise<Result<string[]>> {
    return this.mutate((next) => {
      if (!isAddress(address)) return { result: fail(400, "not a G... account address") };
      if (typeof action !== "string" || !DECISIONS.has(action)) return { result: fail(400, "action must be approve, reject or remove") };
      const at = new Date(this.now()).toISOString();
      const application = next.applications.get(address);
      if (action === "approve") {
        next.approved.add(address);
        if (application && application.status !== "approved") next.applications.set(address, { ...application, status: "approved", decidedAt: at });
      } else if (action === "reject") {
        if (application?.status !== "pending") return { result: fail(404, "no pending application from this address") };
        next.applications.set(address, { ...application, status: "rejected", decidedAt: at });
      } else {
        if (!next.approved.delete(address)) return { result: fail(404, "not an approved leader") };
        if (application) next.applications.set(address, { ...application, status: "rejected", decidedAt: at });
      }
      return { result: { ok: true, value: [...next.approved] }, note: `leaders: ${action} ${address}` };
    });
  }

  private seeded(): State {
    return { approved: new Set(this.seed), applications: new Map() };
  }

  /** A rejection whose lock has passed: it is forgotten, and the address applies afresh. */
  private expired(a: Application): boolean {
    return a.status === "rejected" && a.decidedAt !== null && Date.parse(a.decidedAt) + REAPPLY_AFTER_MS <= this.now();
  }

  /**
   * Run `change` on a copy of the state, one change at a time, with expired rejections pruned;
   * when it succeeds, write the copy and only then make it the state and log it, so a failed write
   * changes nothing. A failed write answers 500 with a fixed text (never a path or a system error).
   */
  private mutate<T>(change: (next: State) => Change<T>): Promise<Result<T>> {
    return this.enqueue(async () => {
      const next: State = { approved: new Set(this.state.approved), applications: new Map(this.state.applications) };
      for (const [address, a] of next.applications) if (this.expired(a)) next.applications.delete(address);
      const { result, note } = change(next);
      if (!result.ok) return result;
      try {
        await this.persist(next);
      } catch (e) {
        this.log(`leaders: the file could not be saved (${(e as NodeJS.ErrnoException).code ?? "error"}); nothing changed`);
        return fail(500, SAVE_FAILED);
      }
      this.state = next;
      if (note) this.log(note);
      return result;
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async persist(state: State): Promise<void> {
    if (!this.file) return;
    const dir = dirname(this.file);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.${basename(this.file)}.${process.pid}.tmp`);
    try {
      await writeFile(tmp, JSON.stringify({ approved: [...state.approved], applications: [...state.applications.values()] }), { mode: 0o600 });
      await rename(tmp, this.file);
    } catch (e) {
      await unlink(tmp).catch(() => undefined);
      throw e;
    }
  }
}

/** The application fields of a request body, trimmed and checked. */
function validate(body: unknown): Result<{ name: string; contact: string; style: string }> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail(400, "the body must be { name, contact, style }");
  const b = body as Record<string, unknown>;
  const name = text(b.name, "name", 60);
  if (!name.ok) return name;
  const style = text(b.style, "style", 280);
  if (!style.ok) return style;
  const contact = contactLink(b.contact);
  if (!contact.ok) return contact;
  return { ok: true, value: { name: name.value, contact: contact.value, style: style.value } };
}

function text(value: unknown, field: string, max: number): Result<string> {
  if (typeof value !== "string") return fail(400, `${field} is required`);
  if (LONE_SURROGATE.test(value)) return fail(400, `${field} is not well-formed text`);
  const t = value.trim();
  const length = [...t].length;
  if (length === 0 || length > max) return fail(400, `${field} must be 1 to ${max} characters`);
  if (FORBIDDEN.test(t)) return fail(400, `${field} must not contain control or invisible characters`);
  if (!VISIBLE.test(t)) return fail(400, `${field} must contain a visible character`);
  return { ok: true, value: t };
}

const CONTACT_ERROR = "contact must be an https:// link on x.com, twitter.com or t.me, at most 200 characters";

/** An `https://` link on an allowed host, as the URL parser writes it. */
function contactLink(value: unknown): Result<string> {
  if (typeof value !== "string") return fail(400, CONTACT_ERROR);
  const t = value.trim();
  if (t.length > 200 || !t.startsWith("https://") || FORBIDDEN.test(t) || LONE_SURROGATE.test(t)) return fail(400, CONTACT_ERROR);
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return fail(400, CONTACT_ERROR);
  }
  if (url.protocol !== "https:" || !CONTACT_HOSTS.has(url.hostname) || url.username || url.password || url.port) return fail(400, CONTACT_ERROR);
  if (url.href.length > 200) return fail(400, CONTACT_ERROR);
  return { ok: true, value: url.href };
}

/** The state a file holds, dropping malformed entries; null when the file is not such an object. */
function parseState(text: string): State | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as { approved?: unknown; applications?: unknown };
  if (!Array.isArray(r.approved) || !Array.isArray(r.applications)) return null;
  const approved = new Set(r.approved.filter(isAddress));
  const applications = new Map<string, Application>();
  for (const a of r.applications) {
    if (!isApplication(a) || applications.has(a.address)) continue;
    const { address, name, contact, style, status, createdAt, decidedAt } = a;
    applications.set(address, { address, name, contact, style, status, createdAt, decidedAt });
  }
  return { approved, applications };
}

function isApplication(a: unknown): a is Application {
  if (typeof a !== "object" || a === null) return false;
  const x = a as Record<string, unknown>;
  return (
    isAddress(x.address) &&
    typeof x.name === "string" &&
    typeof x.contact === "string" &&
    typeof x.style === "string" &&
    (x.status === "pending" || x.status === "approved" || x.status === "rejected") &&
    typeof x.createdAt === "string" &&
    (x.decidedAt === null || typeof x.decidedAt === "string")
  );
}
