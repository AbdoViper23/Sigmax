import { Link } from "@tanstack/react-router";
import { EyeIcon, LockKeyholeIcon, ScrollTextIcon } from "lucide-react";
import type { ReactNode } from "react";

import { shortAddress } from "@/lib/format";
import { signalSizeBps, type PublishInput } from "@/lib/studio";
import { cn } from "@/lib/utils";
import { cardClass } from "@/components/ui/card";

/**
 * Who sees what, mirrored live from the form: what becomes public once vaults trade, what stays
 * sealed to the enclave, and the two hashes the chain stores at commit. Sealed values are drawn as
 * bars, not fake ciphertext, so nothing here looks like data it is not.
 */
export function SealedPreview({ value, className }: { value: PublishInput; className?: string }) {
  const isClose = value.kind === "close";
  const size =
    isClose && value.closeAll ? "All of it" : signalSizeBps(value) !== null ? `${(isClose ? value.closePct : value.sizePct).trim()}%` : "Not set";
  return (
    <figure className={cn(cardClass, "flex flex-col gap-4", className)} aria-labelledby="sealed-preview-title" data-testid="sealed-preview">
      <figcaption id="sealed-preview-title" className="font-semibold">
        Who sees what
      </figcaption>

      <Section icon={EyeIcon} title="Public once vaults trade" tone="plain">
        <Row label="Trade">
          <span className="font-medium">
            <span className={isClose ? "text-danger" : "text-success"}>{isClose ? "Sell" : "Buy"}</span> {value.base}{" "}
            <span className="font-normal text-muted-foreground">{isClose ? "for" : "with"}</span> {value.quote}
          </span>
        </Row>
        <p className="text-xs text-muted-foreground">Each copied swap is a public transaction from the follower's vault, with its amounts.</p>
      </Section>

      <Section icon={LockKeyholeIcon} title="Sealed: only the enclave opens it" tone="sealed">
        <Row label="Size">
          <Sealed shown={size} />
        </Row>
        {!isClose && (
          <>
            <Row label="Take profit" note="recorded only">
              {value.takeProfit.trim() ? <Sealed shown="Set" /> : <NotSet />}
            </Row>
            <Row label="Stop loss" note="recorded only">
              {value.stopLoss.trim() ? <Sealed shown="Set" /> : <NotSet />}
            </Row>
          </>
        )}
        {isClose && (
          <Row label="Closes">
            {value.entryRef ? (
              <span className="font-mono text-xs" translate="no">
                {shortAddress(value.entryRef, 6)}
              </span>
            ) : (
              <NotSet />
            )}
          </Row>
        )}
        <p className="text-xs text-muted-foreground" data-testid="software-mode-note">
          Today the enclave runs in software mode: its operator could read signals. Hardware attestation removes this in a later release.{" "}
          <Link to="/network" hash="enclave" className="font-medium text-foreground underline underline-offset-4">
            Check the enclave
          </Link>
        </p>
      </Section>

      <Section icon={ScrollTextIcon} title="Stored by the Signal Registry" tone="plain">
        <p className="text-sm text-muted-foreground">
          Your address, the time, a commitment and the ciphertext's hash. The hashes prove later what you sent and when, without saying what it
          was.
        </p>
      </Section>
    </figure>
  );
}

function Section({ icon: Icon, title, tone, children }: { icon: typeof EyeIcon; title: string; tone: "plain" | "sealed"; children: ReactNode }) {
  return (
    <div className={cn("flex flex-col gap-2.5 rounded-lg border p-3.5", tone === "sealed" ? "border-primary/30 bg-accent/40" : "bg-background")}>
      <div className={cn("flex items-center gap-1.5 text-sm font-medium", tone === "sealed" ? "text-accent-foreground" : "text-foreground")}>
        <Icon className={cn("size-4 shrink-0", tone === "sealed" ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
        {title}
      </div>
      {children}
    </div>
  );
}

function Row({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-6 items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">
        {label}
        {note && <span className="text-xs"> ({note})</span>}
      </span>
      {children}
    </div>
  );
}

/** A sealed value: what the leader chose (the size, or "Set" for a price), and a bar standing for its ciphertext. */
function Sealed({ shown }: { shown: string }) {
  return (
    <span className="flex items-center gap-2">
      <span className="tabular-nums text-foreground/70">{shown}</span>
      <span aria-hidden="true" className="h-2 w-14 rounded-full bg-[repeating-linear-gradient(90deg,var(--primary)_0_3px,transparent_3px_6px)] opacity-60" />
    </span>
  );
}

function NotSet() {
  return <span className="text-muted-foreground">Not set</span>;
}
