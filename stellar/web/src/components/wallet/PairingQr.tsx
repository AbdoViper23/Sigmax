import { encode } from "uqr";

/**
 * A WalletConnect pairing link as a QR code: an SVG path of the dark modules, drawn in
 * `currentColor` on a white tile (no inline styles, no canvas). Loaded only with WalletConnect.
 */
export default function PairingQr({ uri, label }: { uri: string; label: string }) {
  const qr = encode(uri, { ecc: "M", border: 2 });
  let d = "";
  qr.data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return (
    <svg
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className="aspect-square w-full max-w-64 rounded-lg bg-white text-black"
      data-testid="wallet-qr"
    >
      <path d={d} fill="currentColor" />
    </svg>
  );
}
