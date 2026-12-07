import { CheckIcon, CopyIcon, MonitorIcon, Share2Icon, WalletIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { EmptyState } from "@/components/sigmax/states";
import { USDC_FAUCET_LINE } from "@/components/sigmax/TestFunds";
import { WalletButton } from "@/components/sigmax/WalletButton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { IS_TESTNET } from "@/lib/deployment";
import { INSTALL_URL } from "@/lib/wallet/freighter";
import { useWallet } from "@/lib/wallet/context";

const NETWORK = IS_TESTNET ? "Testnet" : "Mainnet";

/**
 * Said wherever a phone visitor learns what following needs (decision 7). Checked against Varial's
 * own docs (docs.varialwallet.com, December 2026): its mobile app connects to web apps through
 * WalletConnect v2 only, which Sigmax does not support yet, and the browser extension is desktop
 * only. So this is Sigmax's limit, never "no mobile wallet exists".
 */
export const PHONE_WALLET_LINE =
  "Sigmax works with the Varial (formerly Freighter) browser extension on a computer for now. The Varial mobile app connects to web apps through WalletConnect, which Sigmax does not support yet. Open this page on a computer to follow.";

/** A phone or tablet: a coarse pointer, or a narrow screen. Read once on mount (no layout shift on the server: there is none). */
function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    setPhone(window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(max-width: 767px)").matches);
  }, []);
  return phone;
}

/**
 * The follow flow's "connect your wallet" panel. It says before the tap that a Stellar wallet is
 * needed, and when Connect fails it says why right here, next to the button that was tapped (and
 * in a toast), with focus moved to the notice: the page-top notice is out of view on a phone by
 * this step (decision 8).
 */
export function ConnectPanel() {
  const wallet = useWallet();
  const phone = usePhone();
  const noticeRef = useRef<HTMLDivElement>(null);
  const lastError = useRef(wallet.error);

  // A new connection problem while this panel is shown: announce it and bring it into view.
  useEffect(() => {
    if (wallet.error && wallet.error !== lastError.current) {
      toast.add({
        title: wallet.unavailable ? "No wallet found" : "The wallet did not connect",
        description: wallet.unavailable
          ? phone
            ? "Sigmax needs the Varial browser extension on a computer for now."
            : `Install Varial (formerly Freighter) and set it to ${NETWORK}.`
          : wallet.error,
        type: "error",
      });
      requestAnimationFrame(() => {
        noticeRef.current?.scrollIntoView({ block: "center" });
        noticeRef.current?.focus({ preventScroll: true });
      });
    }
    lastError.current = wallet.error;
  }, [wallet.error, wallet.unavailable, phone]);

  return (
    <div className="flex flex-col gap-4">
      <EmptyState
        icon={WalletIcon}
        title="Connect your wallet to continue"
        description={
          <>
            Your vault is owned by the account you connect. Creating it costs a small {NETWORK} fee and moves no funds; the deposit comes from the same
            wallet.{" "}
            <span className="font-medium text-foreground" data-testid="wallet-needed">
              Needs a Stellar wallet: the Varial (formerly Freighter) browser extension on a computer for now, set to {NETWORK}.
            </span>
          </>
        }
        action={<WalletButton />}
      />
      {wallet.error && (
        <div ref={noticeRef} tabIndex={-1} className="rounded-xl outline-none" data-testid="follow-wallet-error">
          <Alert variant={wallet.unavailable ? "info" : "warning"} data-phone={wallet.unavailable && phone ? "true" : undefined}>
            {wallet.unavailable && phone ? <MonitorIcon aria-hidden="true" /> : <WalletIcon aria-hidden="true" />}
            <AlertTitle>{wallet.unavailable ? (phone ? "No wallet found: open this page on a computer" : "No wallet found") : "The wallet did not connect"}</AlertTitle>
            <AlertDescription>
              {wallet.unavailable && phone ? (
                <div className="flex flex-col items-start gap-3">
                  <p data-testid="phone-wallet-line">
                    {PHONE_WALLET_LINE} <ExternalLink href={INSTALL_URL}>Get Varial for your computer</ExternalLink>
                  </p>
                  <LinkToComputer />
                </div>
              ) : wallet.unavailable ? (
                <p>
                  Sigmax signs with Varial (formerly Freighter), a Stellar wallet extension for your computer&apos;s browser.{" "}
                  <ExternalLink href={INSTALL_URL}>Install Varial</ExternalLink>, create or import an account, set it to {NETWORK}, then reload this page.
                </p>
              ) : (
                <p>{wallet.error}</p>
              )}
            </AlertDescription>
          </Alert>
        </div>
      )}
    </div>
  );
}

/** "Copy link" and, where the phone offers it, "Share" (to send the page to yourself on a computer). */
function LinkToComputer() {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  useEffect(() => {
    if (copied === "idle") return;
    const t = setTimeout(() => setCopied("idle"), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const url = () => window.location.href;
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url());
            setCopied("copied");
          } catch {
            setCopied("failed");
          }
        }}
        data-testid="copy-page-link"
      >
        {copied === "copied" ? <CheckIcon data-icon="inline-start" aria-hidden="true" /> : <CopyIcon data-icon="inline-start" aria-hidden="true" />}
        {copied === "copied" ? "Link copied" : "Copy link"}
      </Button>
      {canShare && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => void navigator.share({ title: document.title, url: url() }).catch(() => undefined)}
          data-testid="share-page-link"
        >
          <Share2Icon data-icon="inline-start" aria-hidden="true" />
          Send it to yourself
        </Button>
      )}
      <span className="sr-only" aria-live="polite">
        {copied === "copied" ? "Link copied" : copied === "failed" ? "Copy failed: copy the address from your browser's address bar." : ""}
      </span>
    </div>
  );
}

/**
 * For a visitor with no wallet connected, under the limits: what following needs, so nothing on
 * the next steps comes as a surprise. On Testnet the deposit step helps get the test funds.
 */
export function WhatYouNeed() {
  return (
    <aside aria-labelledby="needs-title" className="rounded-xl border bg-muted/40 p-4 text-sm md:px-5" data-testid="follow-needs">
      <h2 id="needs-title" className="font-semibold">
        What you need
      </h2>
      <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
        <li>A Stellar wallet: the Varial (formerly Freighter) browser extension on a computer, set to {NETWORK}. On a phone, open this page on a computer instead.</li>
        {IS_TESTNET ? (
          <>
            <li>Test XLM for network fees, from Friendbot. The deposit step has a button for it.</li>
            <li>Test USDC to deposit, held by your wallet. {USDC_FAUCET_LINE} The deposit step walks you through it.</li>
          </>
        ) : (
          <>
            <li>A little XLM for network fees.</li>
            <li>The USDC you want to deposit, in the same wallet.</li>
          </>
        )}
      </ul>
    </aside>
  );
}
