/**
 * Stellar identicon: the 7x7 mirrored grid LOBSTR shows for every Stellar account, so a leader's
 * picture here matches the one in their own wallet.
 *
 * Ported from stellar-identicon-js 1.0.0 (https://github.com/Lobstrco/stellar-identicon-js,
 * Copyright LOBSTR, Apache License 2.0; the license text is in ./stellar-identicon.LICENSE.txt).
 * Changes from the original: TypeScript, no canvas (the grid is returned as data and drawn as SVG
 * by `AddressAvatar`), and the colour is returned instead of set on a canvas context. The bit
 * layout, byte selection and colour formula are unchanged.
 */

const SIZE = 7;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const CHARMAP: Record<string, number> = Object.fromEntries(ALPHABET.split("").map((c, i) => [c, i]));

/** RFC 4648 base32 decode, as the original does it (no padding handling, unknown chars read as 0). */
function decodeBase32(input: string): number[] {
  const buf: number[] = [];
  let shift = 8;
  let carry = 0;
  for (const char of input.toUpperCase()) {
    const symbol = (CHARMAP[char] ?? 0) & 0xff;
    shift -= 5;
    if (shift > 0) {
      carry |= symbol << shift;
    } else if (shift < 0) {
      buf.push(carry | (symbol >> -shift));
      shift += 8;
      carry = (symbol << shift) & 0xff;
    } else {
      buf.push(carry | symbol);
      shift = 8;
      carry = 0;
    }
  }
  if (shift !== 8 && carry !== 0) buf.push(carry);
  return buf;
}

const getBit = (position: number, bytes: number[]) => ((bytes[Math.floor(position / 8)] ?? 0) & (1 << (7 - (position % 8)))) !== 0;

/** HSV (0..1) to an `rgb()` string. */
function hsvToRgb(h: number, s: number, v: number): string {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6]!;
  return `rgb(${Math.round(r! * 255)}, ${Math.round(g! * 255)}, ${Math.round(b! * 255)})`;
}

export interface Identicon {
  /** `matrix[row][column]`, 7 x 7, mirrored left to right. */
  matrix: boolean[][];
  color: string;
}

/** The identicon of a Stellar address (G... account or C... contract). Pure and deterministic. */
export function stellarIdenticon(address: string): Identicon {
  const bytes = decodeBase32(address).slice(2, 16);
  const bits = bytes.slice(1);
  const matrix = Array.from({ length: SIZE }, () => Array<boolean>(SIZE).fill(false));
  const columns = Math.ceil(SIZE / 2);
  for (let column = 0; column < columns; column++) {
    for (let row = 0; row < SIZE; row++) {
      if (getBit(column + row * columns, bits)) {
        matrix[row]![column] = true;
        matrix[row]![SIZE - column - 1] = true;
      }
    }
  }
  return { matrix, color: hsvToRgb((bytes[0] ?? 0) / 255, 0.7, 0.8) };
}
