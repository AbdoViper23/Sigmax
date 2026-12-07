import { WalletIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { EmptyState } from "@/components/sigmax/states";
import { USDC_FAUCET_LINE } from "@/components/sigmax/TestFunds";
import { WalletButton } from "@/components/sigmax/WalletButton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toast } from "@/components/ui/toast";
import { IS_TESTNET } from "@/lib/deployment";
import { INSTALL_URL } from "@/lib/wallet/freighter";
import { useWallet } from "@/lib/wallet/context";

const NETWORK = IS_TESTNET ? "Testnet" : "Mainnet";

/**
 * The follow flow's "connect your wallet" panel. It says before the tap that a Stellar wallet is
 * needed, and when Connect fails it says why right here, next to the button that was tapped (and
 * in a toast), with focus moved to the notice: the page-top notice is out of view on a phone by
 * this step (decision 8).
 */
export function ConnectPanel() {
  const wallet = useWallet();
  const noticeRef = useRef<HTMLDivElement>(null);
  const lastError = useRef(wallet.error);

  // A new connection problem while this panel is shown: announce it and bring it into view.
  useEffect(() => {
    if (wallet.error && wallet.error !== lastError.current) {
      toast.add({
        title: wallet.unavailable ? "No wallet found" : "The wallet did not connect",
        description: wallet.unavailable ? `Install Varial (formerly Freighter) and set it to ${NETWORK}.` : wallet.error,
        type: "error",
      });
      requestAnimationFrame(() => {
        noticeRef.current?.scrollIntoView({ block: "center" });
        noticeRef.current?.focus({ preventScroll: true });
      });
    }
    lastError.current = wallet.error;
  }, [wallet.error, wallet.unavailable]);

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
              Needs a Stellar wallet: Varial (formerly Freighter), set to {NETWORK}.
            </span>
          </>
        }
        action={<WalletButton />}
      />
      {wallet.error && (
        <div ref={noticeRef} tabIndex={-1} className="rounded-xl outline-none" data-testid="follow-wallet-error">
          <Alert variant={wallet.unavailable ? "info" : "warning"}>
            <WalletIcon aria-hidden="true" />
            <AlertTitle>{wallet.unavailable ? "No wallet found" : "The wallet did not connect"}</AlertTitle>
            <AlertDescription>
              {wallet.unavailable ? (
                <p>
                  Sigmax signs with Varial (formerly Freighter), a Stellar wallet for your browser. <ExternalLink href={INSTALL_URL}>Install Varial</ExternalLink>,
                  create or import an account, set it to {NETWORK}, then reload this page.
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
        <li>A Stellar wallet: Varial (formerly Freighter), set to {NETWORK}.</li>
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
