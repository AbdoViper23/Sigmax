import { BadgeCheckIcon, CheckIcon, ChevronDownIcon, CopyIcon, SendIcon, Share2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SHARE_ORIGIN } from "@/lib/deployment";
import { plural, shortAddress } from "@/lib/format";
import { useVerifiedDomain, type VerifiedDomain } from "@/lib/leaders";
import { Spinner } from "@/components/ui/spinner";
import { ogImageUrl, profileUrl, shareText, telegramShareUrl, xIntentUrl, type ShareCounts } from "@/lib/studio";
import { cardClass } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The leader's link: `/l/<address>` on the share origin (`profileUrl`). The relay answers it with
 * a page carrying this leader's own preview (title, chain-proven counts, a rendered card) and sends
 * people on to the profile, `/leaders/<address>`. Copy it, hand it to the system share sheet where
 * there is one, or post it on X or Telegram through their plain share links (no script). The counts
 * are the studio's record (`useStudioRecord`), so they agree with it; while the index catches up
 * they say "Updating…", and the post text leaves them out. A domain whose stellar.toml check passed
 * shows in full (never shortened) on the card and goes into the post text as "<domain> (verified)",
 * as the relay's page puts it. Below, roughly how the link unfurls.
 */
export function ShareCard({
  address,
  counts,
  finished = null,
  updating = { signals: false, trades: false, finished: false },
  className,
}: {
  address: string;
  counts: ShareCounts | null;
  /** Finished trades (trades a signal closed), as the public page counts them; null while not known. The link's `?v=` takes the relay's own count, from `counts`. */
  finished?: number | null;
  /** Which counts the index has not caught up with yet (`RecordView`; `finished`: a close's swaps). */
  updating?: { signals: boolean; trades: boolean; finished?: boolean };
  className?: string;
}) {
  const url = profileUrl(address);
  const verified = useVerifiedDomain(address);
  const lagging = updating.signals || updating.trades;
  const text = shareText(lagging ? null : counts, verified?.domain);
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

  const stats = counts
    ? [
        { label: counts.signals === 1 ? "signal" : "signals", value: counts.signals, updating: updating.signals },
        { label: counts.followers === 1 ? "vault following" : "vaults following", value: counts.followers, updating: false },
        { label: counts.copiedTrades === 1 ? "copied trade" : "copied trades", value: counts.copiedTrades, updating: updating.trades },
        ...(finished !== null ? [{ label: finished === 1 ? "finished trade" : "finished trades", value: finished, updating: !!updating.finished }] : []),
      ]
    : null;

  return (
    <section aria-labelledby="share-title" className={cn("flex min-w-0 flex-col gap-4", className)} data-testid="share-card">
      <div>
        <h2 id="share-title" className="text-xl font-semibold tracking-tight">
          Your link
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">Your address is your profile. Anyone with the link can see your record and follow you.</p>
        <p className="mt-2 text-sm font-medium" data-testid="share-guidance">
          Put this link in your X or Telegram bio: that is how your audience knows this address is you.
        </p>
      </div>

      {/* The card itself: identity, real counts, the link. */}
      <div className={cn(cardClass, "relative isolate overflow-hidden")}>
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[radial-gradient(120%_80%_at_100%_0%,var(--accent)_0%,transparent_60%)]" />
        <div className="flex items-center gap-4">
          <AddressAvatar address={address} size={56} className="rounded-xl" />
          <div className="min-w-0">
            <div className="text-sm text-muted-foreground">Leader on Sigmax</div>
            <div className="truncate font-mono text-lg font-semibold" translate="no" title={address}>
              {shortAddress(address, 8)}
            </div>
            {verified && (
              <div className="mt-0.5 flex items-start gap-1.5 text-sm" data-testid="share-domain">
                <BadgeCheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                <span>
                  <span className="font-medium break-all text-foreground" translate="no">
                    {verified.domain}
                  </span>{" "}
                  <span className="text-muted-foreground">(verified)</span>
                </span>
              </div>
            )}
          </div>
        </div>

        {stats && (
          <dl className={cn("mt-5 grid gap-3", stats.length > 3 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")} data-testid="share-stats">
            {stats.map((s) => (
              <div key={s.label} className="flex flex-col">
                <dt className="order-2 text-xs text-muted-foreground">{s.label}</dt>
                <dd className="order-1 text-xl font-semibold tabular-nums">
                  {s.updating ? (
                    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
                      <Spinner className="size-3" aria-hidden="true" />
                      Updating…
                    </span>
                  ) : (
                    s.value.toLocaleString("en-US")
                  )}
                </dd>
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
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<a href={telegramShareUrl(text, url)} target="_blank" rel="noreferrer noopener" />}
            data-testid="share-telegram"
          >
            <SendIcon data-icon="inline-start" aria-hidden="true" />
            Share on Telegram<span className="sr-only"> (opens in a new tab)</span>
          </Button>
        </div>
      </div>

      <LinkPreview address={address} counts={counts} updating={lagging} verified={verified} />
      <DomainHelp address={address} verified={verified} />
    </section>
  );
}

/**
 * How the link unfurls: the relay's per-leader card at the same versioned URL its share page puts
 * on `og:image` (`ogImageUrl`), so the image matches the counts beside it; the static `/og.png` if
 * it cannot be loaded. While the index catches up with a publish, the card is dimmed and says so.
 * Apps crop and lay it out their own way, and refresh it on their own schedule.
 */
function LinkPreview({
  address,
  counts,
  updating,
  verified,
}: {
  address: string;
  counts: ShareCounts | null;
  updating: boolean;
  verified: VerifiedDomain | null;
}) {
  const host = shareHost();
  const src = counts ? ogImageUrl(address, counts) : null;
  const [failed, setFailed] = useState<string | null>(null);
  const isNew = counts !== null && counts.signals === 0 && counts.followers === 0 && counts.copiedTrades === 0;
  const line = counts && !updating
    ? isNew
      ? "No sealed signals and no vault following it yet."
      : `${plural(counts.signals, "sealed signal")}, ${plural(counts.followers, "vault")} following, ${
          typeof counts.finishedTrades === "number" ? `${plural(counts.finishedTrades, "finished trade")}, ` : ""
        }${plural(counts.copiedTrades, "copied trade")}. Copy from a vault you own, inside limits only you can change.`
    : "Copy from a vault you own, inside limits only you can change.";
  const who = isNew ? "New leader" : "Leader";
  return (
    <figure className="flex flex-col gap-2" data-testid="link-preview" data-updating={updating || undefined}>
      <figcaption className="text-sm text-muted-foreground">Roughly how the link looks when you post it</figcaption>
      <div className="overflow-hidden rounded-xl border bg-background">
        <div className="relative">
          {src ? (
            <img
              key={src}
              src={failed === src ? "/og.png" : src}
              onError={() => setFailed(src)}
              width={1200}
              height={630}
              alt=""
              className={cn("aspect-[1200/630] h-auto w-full border-b bg-muted object-cover transition-opacity", updating && "opacity-40")}
              loading="lazy"
              data-testid="link-preview-image"
            />
          ) : (
            <div className="aspect-[1200/630] w-full border-b bg-muted" />
          )}
          {(updating || !src) && (
            <span className="absolute inset-0 flex items-center justify-center p-3" role="status">
              <span className="inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1 text-sm font-medium text-foreground shadow-sm">
                <Spinner className="size-3.5" aria-hidden="true" />
                {src ? "Updating the card…" : "Reading your record…"}
              </span>
            </span>
          )}
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">{host}</span>
          <span className="text-sm font-medium" translate="no">
            {who} {shortAddress(address)}
            {verified && !isNew && (
              <>
                , <span className="break-all">{verified.domain}</span> (verified),
              </>
            )}{" "}
            on Sigmax
          </span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{line}</span>
        </div>
      </div>
    </figure>
  );
}

function shareHost(): string {
  try {
    return new URL(SHARE_ORIGIN).host;
  } catch {
    return SHARE_ORIGIN;
  }
}

/**
 * How a leader gets "example.com · verified by stellar.toml" on their profile (SEP-1, both ways).
 * Shows the leader's own verified domain when the check passed; never echoes an unverified one.
 */
function DomainHelp({ address, verified }: { address: string; verified: VerifiedDomain | null }) {
  return (
    <Collapsible className={cn(cardClass, "p-0")} data-testid="domain-help">
      <CollapsibleTrigger className="group flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-5 py-3 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <span className="flex items-center gap-2">
          <BadgeCheckIcon aria-hidden="true" className="size-4 text-primary" />
          {verified ? "Your domain is verified" : "Verify your domain"}
        </span>
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 border-t px-5 py-4 text-sm text-muted-foreground">
        {verified ? (
          <p>
            Your profile and your row in the directory show{" "}
            <span className="font-medium break-words text-foreground" translate="no">
              {verified.domain}
            </span>{" "}
            · verified by stellar.toml. If you change either side, it disappears at the next check.
          </p>
        ) : (
          <p>Own a website? Link it to this address, and your profile and your row in the directory show your domain, checked by Sigmax.</p>
        )}
        <ol className="flex list-decimal flex-col gap-2 pl-5">
          <li>
            Set this account&apos;s <span className="font-medium text-foreground">home domain</span> to your domain (for example{" "}
            <code className="font-mono text-xs text-foreground">example.com</code>): a Set Options transaction, signed by this wallet, in{" "}
            <ExternalLink href="https://lab.stellar.org/transaction/build">Stellar Lab</ExternalLink> or any wallet that offers it.
          </li>
          <li>
            Publish <code className="font-mono text-xs break-all text-foreground">https://&lt;your domain&gt;/.well-known/stellar.toml</code> with this
            address under <code className="font-mono text-xs text-foreground">ACCOUNTS</code>:
            <pre className="mt-2 rounded-md border bg-background px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap text-foreground" translate="no">
              {`ACCOUNTS = ["${address}"]`}
            </pre>
          </li>
          <li>Sigmax checks both sides and keeps the result for about ten minutes, so the domain appears shortly after.</li>
        </ol>
        <p>
          It proves you control the domain, not who you are. The format is{" "}
          <ExternalLink href="https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0001.md">SEP-1 (stellar.toml)</ExternalLink>.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function XLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-icon="inline-start" className="size-3.5 fill-current">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}
