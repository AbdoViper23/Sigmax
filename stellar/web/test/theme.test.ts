import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, tint, tokens } from "./helpers/contrast";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
// Aurora hues are decoration under their own opacity token, not text colours.
const colours = (sel: ":root" | ".dark") =>
  Object.fromEntries(Object.entries(tokens(css, sel)).filter(([k]) => !k.startsWith("aurora-")));

for (const sel of [":root", ".dark"] as const) {
  describe(`${sel} contrast`, () => {
    const t = tokens(css, sel);
    const need = (name: string) => {
      if (!t[name]) throw new Error(`${sel} has no --${name}`);
      return t[name];
    };
    const text: [string, string][] = [
      ["foreground", "background"], ["foreground", "card"],
      ["muted-foreground", "background"], ["muted-foreground", "card"], ["muted-foreground", "muted"],
      ["primary-foreground", "primary"], ["primary-foreground", "primary-hover"],
      ["accent-foreground", "accent"], ["destructive-foreground", "destructive"],
    ];
    it.each(text)("%s on %s is at least 4.5:1", (fg, bg) => {
      expect(contrast(need(fg), need(bg))).toBeGreaterThanOrEqual(4.5);
    });
    it.each(["success", "warning", "danger", "info"])("%s is at least 4.8:1 on the card and its own tint", (n) => {
      expect(contrast(need(n), need("card"))).toBeGreaterThanOrEqual(4.8);
      expect(contrast(need(n), tint(need(n), need("card"), 0.1))).toBeGreaterThanOrEqual(4.8);
    });
  });
}

describe("dark theme", () => {
  it("defines every colour token :root defines", () => {
    const dark = Object.keys(colours(".dark"));
    expect(Object.keys(colours(":root")).filter((k) => !dark.includes(k))).toEqual([]);
  });
});
