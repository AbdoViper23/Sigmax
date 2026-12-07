/**
 * Applying to lead (`POST /applications`): the relay's field rules, checked here first so the
 * form can say which field is wrong before the wallet is asked to sign. The relay checks them
 * again (`stellar/agent/src/leaders.ts`); keep the two in step.
 */

import type { Application, ApplicationRequest } from "./relay";

export const NAME_MAX = 60;
export const STYLE_MAX = 280;
export const CONTACT_MAX = 200;

/** A rejected address may apply again this long after the decision. */
export const REAPPLY_AFTER_MS = 7 * 24 * 3_600_000;

const CONTACT_HOSTS: ReadonlySet<string> = new Set(["x.com", "twitter.com", "t.me"]);
/**
 * As on the relay: control and format characters (zero-width spaces and joiners, direction marks
 * and overrides, the byte-order mark, the soft hyphen), line and paragraph separators, and the
 * blank fillers that render as nothing.
 */
const FORBIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029\u115f\u1160\u2800\u3164\uffa0]/u;
/** At least one character a reader can see. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
/** A lone surrogate: a string that is not well-formed UTF-16. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export type ApplicationErrors = Partial<Record<keyof ApplicationRequest, string>>;

/**
 * The link as the relay would store it: an `https://` URL on x.com, twitter.com or t.me (exact
 * host), no user, password or port, at most 200 characters. Null for anything else.
 */
export function contactHref(value: string): string | null {
  const t = value.trim();
  if (t.length > CONTACT_MAX || !t.startsWith("https://") || FORBIDDEN.test(t) || LONE_SURROGATE.test(t)) return null;
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !CONTACT_HOSTS.has(url.hostname) || url.username || url.password || url.port) return null;
  return url.href.length > CONTACT_MAX ? null : url.href;
}

/** The relay's checks, in its order: well-formed, length once trimmed, no hidden characters, something visible. */
function textError(value: string, label: string, max: number): string | undefined {
  if (LONE_SURROGATE.test(value)) return `Retype ${label}: it has a broken character.`;
  const t = value.trim();
  const length = [...t].length;
  if (length === 0) return `Enter ${label}.`;
  if (length > max) return `Keep ${label} to ${max} characters.`;
  if (FORBIDDEN.test(t)) return `Remove the hidden or control characters from ${label}.`;
  if (!VISIBLE.test(t)) return `Enter ${label} with letters or numbers.`;
  return undefined;
}

/** What is wrong with each field, in words for the form; empty when the relay would accept it. */
export function applicationErrors(input: ApplicationRequest): ApplicationErrors {
  const errors: ApplicationErrors = {};
  const name = textError(input.name, "a name", NAME_MAX);
  if (name) errors.name = name;
  if (contactHref(input.contact) === null) errors.contact = "Enter your https:// link on x.com, twitter.com or t.me.";
  const style = textError(input.style, "a line about your trading", STYLE_MAX);
  if (style) errors.style = style;
  return errors;
}

/** The fields trimmed, as they are sent. */
export const trimmedApplication = (input: ApplicationRequest): ApplicationRequest => ({
  name: input.name.trim(),
  contact: input.contact.trim(),
  style: input.style.trim(),
});

/** When a rejected application's address may apply again; null for any other application. */
export function reapplyFrom(application: Application): Date | null {
  if (application.status !== "rejected" || !application.decidedAt) return null;
  const at = Date.parse(application.decidedAt);
  return Number.isFinite(at) ? new Date(at + REAPPLY_AFTER_MS) : null;
}
