import { CheckIcon, CopyIcon, Share2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { SigmaxMark } from "@/components/sigmax/SigmaxMark";
import { Button } from "@/components/ui/button";
import { shortAddress } from "@/lib/format";
import { SITE_TITLE } from "@/lib/meta";
import { useLeader } from "@/lib/queries";
import { profileUrl, shareText, xIntentUrl } from "@/lib/studio";
import { cardClass } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The leader's link: their public profile, `/leaders/<address>`. Copy it, hand it to the system
 * share sheet where there is one, or post it on X through the plain web intent (no script). Below,
 * the card a chat app or X shows for the link: the same static image for every leader, because
 * crawlers read the HTML only and do not run this app.
 */
export function ShareCard({ address }: { address: string }) {
  const url = profileUrl(address);
  const text = shareText();
  const leader = useLeader(address);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  useEffect(() => {
    if (copied === "idle") return;
    const t = setTimeout(() => setCopied("idle"), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  };

  const share = async () => {
    try {
      await navigator.share({ title: "Copy my trades on Sigmax", text, url });
    } catch {
      // Dismissed, or not allowed here: the copy button is right beside it.
    }
  };

  const stats = leader.data
    ? [
        { label: "signals", value: leader.data.signals },
        { label: leader.data.followers === 1 ? "vault following" : "vaults following", value: leader.data.followers },
        { label: leader.data.copiedTrades === 1 ? "copied trade" : "copied trades", value: leader.data.copiedTrades },
      ]
    : null;

  return (
    <section aria-labelledby="share-title" className="flex flex-col gap-4" data-testid="share-card">
      <div>
        <h2 id="share-title" className="text-xl font-semibold tracking-tight">
          Your link
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">Your address is your profile. Anyone with the link can see your record and follow you.</p>
      </div>

      {/* The card itself: identity, real counts, the link. */}
      <div className={cn(cardClass, "relative isolate overflow-hidden")}>
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[radial-gradient(120%_80%_at_100%_0%,var(--accent)_0%,transparent_60%)]" />
        <div className="flex items-center gap-4">
          <AddressAvatar address={address} size={56} className="rounded-xl" />
          <div className="min-w-0">
            <div className="text-sm text-muted-foreground">Leader on Sigmax</div>
            <div className="truncate font-mono text-lg font-semibold" translate="no" title={address}>
              {shortAddress(address, 5)}
            </div>
          </div>
        </div>

        {stats && (
          <dl className="mt-5 grid grid-cols-3 gap-3">
            {stats.map((s) => (
              <div key={s.label} className="flex flex-col">
                <dt className="order-2 text-xs text-muted-foreground">{s.label}</dt>
                <dd className="order-1 text-xl font-semibold tabular-nums">{s.value.toLocaleString("en-US")}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="mt-5 flex items-center gap-2 rounded-lg border bg-background py-1 pr-1 pl-3">
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" translate="no" title={url} data-testid="share-url">
            {url}
          </span>
          <Button size="sm" onClick={() => void copy()} data-testid="share-copy">
            {copied === "copied" ? <CheckIcon data-icon="inline-start" aria-hidden="true" /> : <CopyIcon data-icon="inline-start" aria-hidden="true" />}
            {copied === "copied" ? "Copied" : "Copy link"}
          </Button>
        </div>
        <span className="sr-only" aria-live="polite">
          {copied === "copied" ? "Link copied" : copied === "failed" ? "Copy failed: select the link and copy it by hand." : ""}
        </span>

        <div className="mt-3 flex flex-wrap gap-2">
          {canShare && (
            <Button variant="outline" size="sm" onClick={() => void share()}>
              <Share2Icon data-icon="inline-start" aria-hidden="true" />
              Share…
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<a href={xIntentUrl(text, url)} target="_blank" rel="noreferrer noopener" />}
            data-testid="share-x"
          >
            <XLogo />
            Post on X<span className="sr-only"> (opens in a new tab)</span>
          </Button>
        </div>
      </div>

      <LinkPreview />
    </section>
  );
}

/** How the link unfurls: the static Open Graph card from index.html, the same for every leader. */
function LinkPreview() {
  const host = typeof window !== "undefined" ? window.location.host : "";
  return (
    <figure className="flex flex-col gap-2" data-testid="link-preview">
      <figcaption className="text-sm text-muted-foreground">How the link looks when you post it</figcaption>
      <div className="overflow-hidden rounded-xl border bg-background">
        <img src="/og.png" width={1200} height={630} alt="" className="aspect-[1200/630] h-auto w-full border-b bg-muted object-cover" loading="lazy" />
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">{host}</span>
          <span className="truncate text-sm font-medium">{SITE_TITLE}</span>
          <span className="line-clamp-2 text-xs text-muted-foreground">
            Leaders publish sealed signals; every follower trades from their own vault, inside limits only they can change.
          </span>
        </div>
      </div>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <SigmaxMark className="mt-px size-3.5 shrink-0" />
        Every Sigmax link shows this card for now. Your address and record appear when someone opens it.
      </p>
    </figure>
  );
}

function XLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-icon="inline-start" className="size-3.5 fill-current">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}
