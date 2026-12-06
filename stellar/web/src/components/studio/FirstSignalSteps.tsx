import { LockKeyholeIcon, ScrollTextIcon, VaultIcon } from "lucide-react";

const STEPS = [
  {
    icon: LockKeyholeIcon,
    title: "You seal it here",
    body: "Pick the pair and the size. This browser encrypts the signal to the enclave's key before it goes anywhere.",
  },
  {
    icon: ScrollTextIcon,
    title: "Your wallet commits it",
    body: "One signature stores its hash in the Signal Registry, under your address, before any trade happens.",
  },
  {
    icon: VaultIcon,
    title: "Vaults that follow you copy it",
    body: "Each follower's vault trades it within its owner's limits. You see every vault's result on this page.",
  },
] as const;

/** A leader with no signals yet: what publishing does, in three steps. */
export function FirstSignalSteps() {
  return (
    <div className="rounded-xl border border-dashed bg-card/60 p-5" data-testid="first-signal">
      <p className="font-medium">No signals yet. Here is what happens when you publish one.</p>
      <ol className="mt-4 grid gap-5 sm:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex gap-3 sm:flex-col">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground" aria-hidden="true">
              <s.icon className="size-4" />
            </span>
            <div>
              <h3 className="font-semibold">
                <span className="sr-only">Step {i + 1}: </span>
                {s.title}
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
