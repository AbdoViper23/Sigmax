export type Lch = [number, number, number];
type Rgb = [number, number, number];
/** oklch to linear sRGB, clamped. */
export function linear([l, c, h]: Lch): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S].map((v) => Math.min(1, Math.max(0, v))) as Rgb;
}
const lum = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}
const enc = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const dec = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** `fg` at `alpha` over `bg`, composited in sRGB as a browser does. */
export const tint = (fg: Rgb, bg: Rgb, alpha: number): Rgb => fg.map((v, i) => dec(enc(v) * alpha + enc(bg[i]!) * (1 - alpha))) as Rgb;
/** Every `--name: oklch(l c h)` in the first block opened by `selector {`, as linear sRGB. */
export function tokens(css: string, selector: ":root" | ".dark"): Record<string, Rgb> {
  const open = css.indexOf(`${selector} {`);
  if (open < 0) return {};
  let depth = 0, end = css.length;
  for (let i = css.indexOf("{", open); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) { end = i; break; }
  }
  const out: Record<string, Rgb> = {};
  const block = css.slice(open, end).replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of block.matchAll(/--([\w-]+):\s*oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/g)) {
    out[m[1]!] = linear([Number(m[2]), Number(m[3]), Number(m[4])]);
  }
  return out;
}
