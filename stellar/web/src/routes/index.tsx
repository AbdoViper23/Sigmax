import { createFileRoute } from "@tanstack/react-router";
import { ArrowRightIcon, CheckCircle2Icon, EyeOffIcon, ScrollTextIcon } from "lucide-react";

import { NetworkProof, VerifyLink } from "@/components/landing/NetworkProof";
import { SealedSignalCard, useHeroMotion } from "@/components/landing/SealedSignalCard";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { cardClass } from "@/components/ui/card";
import { COPY_TERMS, FEES } from "@/lib/copy";
import { cn } from "@/lib/utils";
import { titled } from "@/lib/meta";

export const Route = createFileRoute("/")({
  head: titled(),
  component: Landing,
});

function Landing() {
  return (
    <div className="flex flex-col">
      <Hero />
      <LeaderPitch />
      <SignalPath />
      <Promises />
      <LiveProof />
      <Audiences />
    </div>
  );
}

// -- hero ---------------------------------------------------------------------------------------

function Hero() {
  const motion = useHeroMotion();
  return (
    // `isolate` keeps the aurora behind this section only; the colour in this design lives here.
    // The card's pause button (and its end) stops the aurora too.
    <section className="relative isolate overflow-hidden" aria-labelledby="hero-title" data-motion={motion.moving ? undefined : "paused"}>
      <div className="aurora" aria-hidden="true">
        <div className="aurora-blob aurora-blob-1" />
        <div className="aurora-blob aurora-blob-2" />
        <div className="aurora-blob aurora-blob-3" />
      </div>
      <div className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 px-4 py-16 md:grid-cols-[1.05fr_0.95fr] md:py-24">
        <div className="min-w-0">
          <h1 id="hero-title" className="max-w-xl animate-enter text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl md:text-6xl">
            Copy traders on the record. <span className="block text-primary-hover">Without trusting them.</span>
          </h1>
          <p className="mt-5 max-w-xl animate-enter text-lg text-foreground/80 enter-delay-1">
            Leaders publish <span className="font-medium text-foreground">sealed</span> signals, each committed on Stellar before the trade it
            causes, so their record cannot be edited afterwards. An enclave, in software mode on Testnet today, copies each trade into{" "}
            <span className="font-medium text-foreground">your own vault</span>, inside limits only you can change. You get the trade, never the
            strategy.
          </p>
          <div className="mt-8 flex animate-enter flex-wrap items-center gap-3 enter-delay-2">
            <ButtonLink to="/leaders" size="lg" className="group px-4" data-testid="cta-find-leader">
              Find a leader
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" className="transition-transform duration-150 group-hover:translate-x-0.5" />
            </ButtonLink>
            <ButtonLink to="/studio" size="lg" variant="outline" className="px-4" data-testid="cta-become-leader">
              Become a leader
            </ButtonLink>
          </div>
          <ul className="mt-8 flex animate-enter flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground enter-delay-3">
            {["Funds stay in your vault", "Limits enforced on-chain", "Exit any time"].map((t) => (
              <li key={t} className="inline-flex items-center gap-1.5">
                <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" /> {t}
              </li>
            ))}
          </ul>
        </div>
        <SealedSignalCard motion={motion} className="min-w-0 animate-enter enter-delay-1" />
      </div>
    </section>
  );
}

// -- for traders with an audience ---------------------------------------------------------------

/** The leader's two pains, answered next to the hero: calls seen before they trade, and a record nobody believes. */
function LeaderPitch() {
  return (
    <section className="border-t" aria-labelledby="pitch-title" data-testid="leader-pitch">
      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-10 md:grid-cols-[minmax(0,16rem)_1fr_1fr_auto] md:items-start md:gap-8">
        <div>
          <h2 id="pitch-title" className="text-xl font-semibold tracking-tight">
            For traders with an audience
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">Your calls stay sealed until the vaults trade, and are never posted in advance.</p>
        </div>
        <p className="flex gap-3 text-sm text-muted-foreground">
          <EyeOffIcon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
          <span>
            <span className="font-medium text-foreground">Sealed until it trades.</span> Your signal stays sealed until the vaults trade. It is never
            posted in advance: it reaches your followers&apos; vaults as trades, not as a post to copy. In software mode on Testnet today, the
            enclave&apos;s operator could read it.
          </span>
        </p>
        <p className="flex gap-3 text-sm text-muted-foreground">
          <ScrollTextIcon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
          <span>
            <span className="font-medium text-foreground">A record nobody can fake.</span> Each call is committed on Stellar before its outcome, so
            screenshots are not needed and losses cannot be deleted.
          </span>
        </p>
        <ButtonLink to="/studio" variant="outline" className="group self-start" data-testid="pitch-studio">
          Open the Studio
          <ArrowRightIcon data-icon="inline-end" aria-hidden="true" className="transition-transform duration-150 group-hover:translate-x-0.5" />
        </ButtonLink>
      </div>
    </section>
  );
}

// -- how it works --------------------------------------------------------------------------------

/** One handoff in a signal's path. `where` names the real component, which a reader can check. */
const STAGES = [
  {
    where: "the leader's browser",
    title: "Sealed before it leaves",
    body: "The leader's pair, size, take profit and stop loss are encrypted on their own machine, to the enclave key published in the Enclave Registry.",
  },
  {
    where: "Signal Registry on Stellar",
    title: "Committed before any trade",
    body: "The leader's wallet stores a hash of the signal, bound to their address. The record exists before the outcome does, and cannot be edited after.",
  },
  {
    where: "the enclave",
    title: "Opened once, to size each trade",
    body: "It decrypts the signal, reads each vault's balance, limits and the Reflector price from Stellar itself, and signs one swap per vault.",
  },
  {
    where: "your vault, then an Aquarius pool",
    title: "Checked on-chain, then swapped",
    body: "Your vault re-checks the signature, your limits and the oracle price before the pool fills the trade. A failed check stops only that trade.",
  },
] as const;

/** The profile's "How it works" link lands here (`/#path-title`): the path from a leader's signal to the follower's vault. */
function SignalPath() {
  return (
    <section className="border-t bg-card/40" aria-labelledby="path-title">
      <div className="mx-auto max-w-6xl px-4 py-16 md:py-20">
        <h2 id="path-title" className="max-w-2xl text-3xl font-semibold tracking-tight md:text-4xl">
          How a copied trade happens.
        </h2>
        <p className="mt-3 max-w-[65ch] text-muted-foreground">
          The strategy is readable in one place only, the enclave. Follow a signal from the leader&apos;s keyboard to your balance. Everything that protects your funds is a contract on Stellar; the
          enclave and the relay can only propose a trade, and your vault decides.
        </p>
        <ol className="mt-10 grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
          {STAGES.map((s) => (
            <li key={s.title}>
              {/* The rule is the sequence marker; the list order carries the sequence for assistive tech. */}
              <span className="block h-0.5 w-10 rounded-full bg-primary" aria-hidden="true" />
              <div className="mt-3 text-sm text-muted-foreground">{s.where}</div>
              <h3 className="mt-1 font-semibold">{s.title}</h3>
              <p className="mt-1.5 text-sm text-muted-foreground">{s.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// -- safety pillars ------------------------------------------------------------------------------

const PILLARS = [
  {
    title: "Your funds stay in your vault",
    kept: "Kept by your vault contract",
    body: "Only you can withdraw, pause or change limits. The enclave can authorize one swap that fits your limits on the allowlisted pool, and nothing else. A trade back into your funding asset is never limited, so you can always exit.",
  },
  {
    title: "The strategy stays sealed",
    kept: "Kept by encrypting in the browser",
    body: "Only hashes go on-chain. Today the enclave runs in software mode on Testnet: signals are hidden from the chain, not from the operator. Hardware attestation comes in a later release.",
  },
  {
    title: "The record cannot be rewritten",
    kept: "Kept by commit order",
    body: "Each signal's hash lands on Stellar before any trade it causes. A losing signal cannot be quietly removed afterwards, and every copied trade links to its transaction.",
  },
] as const;

function Promises() {
  return (
    <section className="mx-auto w-full max-w-6xl px-4 py-16 md:py-20" aria-labelledby="promises-title">
      <h2 id="promises-title" className="max-w-2xl text-3xl font-semibold tracking-tight md:text-4xl">
        Each promise is kept by something other than us.
      </h2>
      <div className="mt-10 grid gap-4 md:grid-cols-3">
        {PILLARS.map((p) => (
          <div key={p.title} className={cardClass}>
            <h3 className="font-semibold">{p.title}</h3>
            <div className="mt-1 text-sm font-medium text-primary">{p.kept}</div>
            <p className="mt-3 text-sm text-muted-foreground">{p.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

// -- live network proof --------------------------------------------------------------------------

function LiveProof() {
  return (
    <section className="border-t bg-card/40" aria-labelledby="proof-title" data-testid="network-proof">
      <div className="mx-auto max-w-6xl px-4 py-16 md:py-20">
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <h2 id="proof-title" className="max-w-2xl text-3xl font-semibold tracking-tight md:text-4xl">
              Running now on Stellar Testnet.
            </h2>
            <p className="mt-3 max-w-[65ch] text-muted-foreground">Read live by this page from the chain and the relay, not written by us.</p>
          </div>
          <VerifyLink />
        </div>
        <div className="mt-8">
          <NetworkProof />
        </div>
      </div>
    </section>
  );
}

// -- for followers and leaders -------------------------------------------------------------------

function Audiences() {
  return (
    <section className="border-t" aria-label="Who Sigmax is for">
      <div className="mx-auto grid max-w-6xl gap-4 px-4 py-16 md:grid-cols-2 md:py-20">
        <Audience
          title="For followers"
          points={[
            "Copy a leader automatically, from a vault you own.",
            "Set the most per buy, per day and the price band, in plain numbers.",
            "Pause or withdraw at any time, with no lockup.",
            FEES.line,
          ]}
          cta={
            <ButtonLink to="/leaders" variant="outline" className="group self-start">
              Find a leader
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" className="transition-transform duration-150 group-hover:translate-x-0.5" />
            </ButtonLink>
          }
        />
        <Audience
          title="For leaders"
          points={[
            "Publish a signal in a few clicks; it is sealed before it leaves your browser.",
            "Build a record that is committed on-chain before every outcome.",
            "Share one link, your address, and see which vaults copied each signal.",
          ]}
          cta={
            <ButtonLink to="/studio" variant="outline" className="group self-start">
              Become a leader
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" className="transition-transform duration-150 group-hover:translate-x-0.5" />
            </ButtonLink>
          }
        />
      </div>
    </section>
  );
}

function Audience({ title, points, cta }: { title: string; points: string[]; cta: React.ReactNode }) {
  return (
    <div className={cn(cardClass, "flex flex-col")}>
      <h3 className="text-base font-semibold">{title}</h3>
      <ul className="mt-4 flex flex-1 flex-col gap-3">
        {points.map((p) => (
          <li key={p} className="flex gap-2.5 text-sm text-muted-foreground">
            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <span>{p}</span>
          </li>
        ))}
      </ul>
      <div className="mt-6">{cta}</div>
    </div>
  );
}
