import { ArrowLeftIcon, ArrowUpRightIcon, CheckIcon, CopyIcon, TriangleAlertIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";

import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { IS_TESTNET } from "@/lib/deployment";
import { cn } from "@/lib/utils";
import { canConnect, pickerEntries, walletInfo, type PickerEntry, type WalletInfo } from "@/lib/wallet/catalog";
import { useWallet } from "@/lib/wallet/context";
import { detectWallet, preloadAdapters } from "@/lib/wallet/modules";

const PairingQr = lazy(() => import("./PairingQr"));
const NETWORK = IS_TESTNET ? "Testnet" : "Mainnet";

/** True when this build offers WalletConnect (`VITE_WALLETCONNECT_PROJECT_ID`). */
const WALLETCONNECT = !!import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim();

/** A phone or tablet: a coarse pointer, or a narrow screen. */
function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    setPhone(window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(max-width: 767px)").matches);
  }, []);
  return phone;
}

/** Ask each wallet whether it is there (no prompts), each answer as it comes. */
function useDetected(open: boolean) {
  const [detected, setDetected] = useState<Partial<Record<WalletInfo["id"], boolean>>>({});
  useEffect(() => {
    if (!open) return;
    let live = true;
    preloadAdapters(WALLETCONNECT);
    for (const id of ["varial", "lobstr", "xbull", "albedo", "hana", "walletconnect"] as const) {
      void detectWallet(id).then((found) => {
        if (live) setDetected((d) => (d[id] === found ? d : { ...d, [id]: found }));
      });
    }
    return () => {
      live = false;
    };
  }, [open]);
  return detected;
}

/** The `wc:` link WalletConnect is waiting on, once its module is loaded. */
function usePairing(active: boolean): string | null {
  const [store, setStore] = useState<{ subscribe: (l: () => void) => () => void; get: () => string | null } | null>(null);
  useEffect(() => {
    if (!active || store) return;
    void import("@/lib/wallet/walletconnect").then((m) => setStore(m.pairingStore));
  }, [active, store]);
  return useSyncExternalStore(
    (l) => store?.subscribe(l) ?? (() => undefined),
    () => (active ? (store?.get() ?? null) : null),
  );
}

/**
 * The wallet picker: every wallet Sigmax supports, found or not, with what each can do. Opened by
 * every Connect button (`wallet.connect()`); rendered once, at the app root.
 *
 * Our own dialog on Base UI rather than the Stellar Wallets Kit's modal: the kit's modal injects
 * a `<style>` element (Twind), which the production CSP (`style-src 'self'`) refuses.
 */
export function WalletPicker() {
  const wallet = useWallet();
  const open = wallet.pickerOpen;
  const detected = useDetected(open);
  const phone = usePhone();
  const entries = pickerEntries(detected, { walletConnect: WALLETCONNECT, lastUsed: wallet.lastUsed });
  const connecting = wallet.status === "connecting" ? wallet.kind : null;
  const pairing = usePairing(open && connecting === "walletconnect");
  const tried = walletInfo(wallet.kind);

  return (
    <Dialog open={open} onOpenChange={wallet.setPickerOpen}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto sm:max-w-lg" data-testid="wallet-picker">
        <DialogHeader>
          <DialogTitle>Connect a wallet</DialogTitle>
          <DialogDescription>
            Sigmax runs on Stellar {NETWORK}. Pick the wallet that holds your account{IS_TESTNET ? ", set to Testnet where it has the setting" : ""}.
          </DialogDescription>
        </DialogHeader>

        {connecting === "walletconnect" && pairing ? (
          <Pairing uri={pairing} onBack={() => wallet.setPickerOpen(false)} />
        ) : (
          <>
            {wallet.error && tried && (
              <Alert variant={wallet.unavailable ? "info" : "warning"} role="alert" data-testid="picker-error">
                <TriangleAlertIcon aria-hidden="true" />
                <AlertTitle>{wallet.unavailable ? `${tried.label} was not found` : `${tried.name} did not connect`}</AlertTitle>
                <AlertDescription>
                  {wallet.unavailable ? (
                    <p>
                      <ExternalLink href={tried.installUrl}>Get {tried.name}</ExternalLink>, then reload this page. Or pick another wallet below.
                    </p>
                  ) : (
                    <p>{wallet.error}</p>
                  )}
                </AlertDescription>
              </Alert>
            )}
            <ul className="flex flex-col gap-2" aria-label="Wallets">
              {entries.map((e) => (
                <WalletRow key={e.info.id} entry={e} busy={connecting === e.info.id} disabled={!!connecting} onPick={() => void wallet.connectWith(e.info.id)} />
              ))}
            </ul>
            <p className="text-xs text-muted-foreground" data-testid="picker-notes">
              {phone ? "On a phone, browser extensions need a computer; try Albedo or the xBull web wallet, which open in a new window. " : ""}
              Only Varial (formerly Freighter) tells Sigmax which network it is on. With the others, check yourself that the wallet is on {NETWORK}.
              {!WALLETCONNECT && " WalletConnect is not offered in this build."}
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

const AVAILABILITY_LABEL: Record<PickerEntry["availability"], string> = {
  detected: "Detected",
  ready: "No install needed",
  checking: "Checking…",
  missing: "Not installed",
};

function WalletRow({ entry, busy, disabled, onPick }: { entry: PickerEntry; busy: boolean; disabled: boolean; onPick: () => void }) {
  const { info, availability } = entry;
  const ready = canConnect(entry);
  const text = (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
        {info.label}
        {entry.lastUsed && <Badge variant="secondary">Last used</Badge>}
        <Badge variant={availability === "detected" ? "success" : "outline"} data-testid="wallet-availability">
          {AVAILABILITY_LABEL[availability]}
        </Badge>
      </span>
      <span className="text-xs font-normal text-muted-foreground">{busy ? `Approve in ${info.name}…` : info.note}</span>
    </>
  );
  const icon = <img src={info.icon} alt="" width={36} height={36} className="size-9 shrink-0 rounded-lg" />;
  return (
    <li data-testid={`wallet-option-${info.id}`} data-availability={availability}>
      {ready ? (
        <button
          type="button"
          onClick={onPick}
          disabled={disabled}
          aria-busy={busy || undefined}
          className={cn(
            "flex w-full items-center gap-3 rounded-lg border bg-card p-3 text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed",
            disabled && !busy && "opacity-60",
            busy && "border-primary",
          )}
        >
          {icon}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">{text}</span>
          {busy && <Spinner aria-hidden="true" />}
        </button>
      ) : (
        // Not installed: nothing to connect yet, so the row offers where to get it instead.
        <div className="flex w-full items-start gap-3 rounded-lg border border-dashed p-3 text-sm">
          {icon}
          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left">
            {text}
            <Button
              variant="outline"
              size="sm"
              className="mt-1.5"
              nativeButton={false}
              render={<a href={info.installUrl} target="_blank" rel="noreferrer noopener" />}
              data-testid={`wallet-install-${info.id}`}
            >
              Get {info.name}
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
              <span className="sr-only"> (opens in a new tab)</span>
            </Button>
          </span>
        </div>
      )}
    </li>
  );
}

function Pairing({ uri, onBack }: { uri: string; onBack: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col items-center gap-4" data-testid="wallet-pairing">
      <Suspense fallback={<Spinner aria-hidden="true" />}>
        <PairingQr uri={uri} label="WalletConnect QR code: scan it with your phone wallet" />
      </Suspense>
      <p className="text-center text-sm text-muted-foreground">
        Scan with a phone wallet that supports Stellar {NETWORK} over WalletConnect, then approve there. This window updates on its own.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            void navigator.clipboard.writeText(uri).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? <CheckIcon data-icon="inline-start" aria-hidden="true" /> : <CopyIcon data-icon="inline-start" aria-hidden="true" />}
          {copied ? "Link copied" : "Copy link"}
        </Button>
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
          Cancel
        </Button>
      </div>
    </div>
  );
}
