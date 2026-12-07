import { describe, expect, it } from "vitest";

import { applicationErrors, contactHref, reapplyFrom, trimmedApplication } from "@/lib/apply";
import type { Application } from "@/lib/relay";

const OK = { name: "Ada", contact: "https://x.com/ada", style: "Swing trades on XLM, a few a week." };

describe("applying to lead", () => {
  it("accepts the relay's valid fields", () => {
    expect(applicationErrors(OK)).toEqual({});
    expect(applicationErrors({ ...OK, contact: " https://t.me/ada " })).toEqual({});
    expect(applicationErrors({ ...OK, contact: "https://twitter.com/ada" })).toEqual({});
    expect(applicationErrors({ ...OK, name: "a".repeat(60), style: "b".repeat(280) })).toEqual({});
  });

  it("refuses each field the relay refuses", () => {
    expect(applicationErrors({ ...OK, name: "  " }).name).toBeDefined();
    expect(applicationErrors({ ...OK, name: "a".repeat(61) }).name).toBeDefined();
    expect(applicationErrors({ ...OK, name: "Ada\u0007" }).name).toBeDefined();
    expect(applicationErrors({ ...OK, name: "Ada\u202eevil" }).name).toBeDefined();
    expect(applicationErrors({ ...OK, style: "" }).style).toBeDefined();
    expect(applicationErrors({ ...OK, style: "b".repeat(281) }).style).toBeDefined();
    expect(applicationErrors({ ...OK, style: "one\ntwo" }).style).toBeDefined();
  });

  it("refuses the hidden characters, fillers and broken text the relay refuses", () => {
    const ch = (cp: number) => String.fromCharCode(cp);
    // Format characters (zero-width space and joiner, direction marks, BOM, soft hyphen), separators, blank fillers.
    for (const cp of [0x200b, 0x200d, 0x200e, 0x061c, 0xfeff, 0x00ad, 0x2060, 0x2028, 0x2029, 0x115f, 0x1160, 0x2800, 0x3164, 0xffa0]) {
      expect(applicationErrors({ ...OK, name: `Ad${ch(cp)}a` }).name, cp.toString(16)).toBeDefined();
      expect(applicationErrors({ ...OK, style: `Swi${ch(cp)}ng` }).style, cp.toString(16)).toBeDefined();
    }
    // Lone surrogates (not well-formed), high and low, in a field and in the contact.
    expect(applicationErrors({ ...OK, name: `Ada${ch(0xd83d)}` }).name).toBeDefined();
    expect(applicationErrors({ ...OK, name: `${ch(0xdc00)}Ada` }).name).toBeDefined();
    expect(contactHref(`https://x.com/ada${ch(0xd83d)}`)).toBeNull();
    // Nothing visible: combining marks only.
    expect(applicationErrors({ ...OK, name: `${ch(0x0301)}${ch(0x0301)}` }).name).toBeDefined();
    // Other scripts and plain emoji (a surrogate pair) pass.
    expect(applicationErrors({ ...OK, name: String.fromCodePoint(0x391, 0x3bb, 0x3c6, 0x3b1), style: `Swing ${String.fromCodePoint(0x1f680)}` })).toEqual({});
  });

  it("takes only an https link on x.com, twitter.com or t.me as the contact", () => {
    for (const bad of [
      "",
      "x.com/ada",
      "http://x.com/ada",
      "javascript:alert(1)",
      "https://www.x.com/ada",
      "https://evil.com/x.com",
      "https://x.com.evil.com/ada",
      "https://user:pw@x.com/ada",
      "https://x.com:8443/ada",
      `https://x.com/${"a".repeat(190)}`,
    ]) {
      expect(contactHref(bad), bad).toBeNull();
      expect(applicationErrors({ ...OK, contact: bad }).contact, bad).toBeDefined();
    }
    expect(contactHref("https://t.me/ada")).toBe("https://t.me/ada");
  });

  it("trims what it sends", () => {
    expect(trimmedApplication({ name: " Ada ", contact: " https://x.com/ada ", style: " Swing " })).toEqual({ name: "Ada", contact: "https://x.com/ada", style: "Swing" });
  });

  it("dates the next application 7 days after a rejection", () => {
    const base: Application = { ...OK, address: "G", status: "rejected", createdAt: "2026-12-01T00:00:00.000Z", decidedAt: "2026-12-02T10:00:00.000Z" };
    expect(reapplyFrom(base)?.toISOString()).toBe("2026-12-09T10:00:00.000Z");
    expect(reapplyFrom({ ...base, status: "pending", decidedAt: null })).toBeNull();
    expect(reapplyFrom({ ...base, status: "approved" })).toBeNull();
  });
});
