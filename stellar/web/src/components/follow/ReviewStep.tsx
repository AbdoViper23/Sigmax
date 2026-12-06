import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react";

import { Address } from "@/components/sigmax/Address";
import type { WorkedExample as Example } from "@/lib/follow";
import { formatDateTime } from "@/lib/format";
import { DAY_SECS, nowSecs, type PolicyForm } from "@/lib/policy";

import { LIMITS, limitText } from "./limits";
import { WorkedExample } from "./WorkedExample";

const CAN = [
  "Buy and sell between the vault's two assets on the one allowlisted Aquarius pool, when this leader signals.",
  "Size each buy within the limits above; your vault re-checks every one on-chain and refuses the rest.",
];
const CANNOT = [
  "Withdraw, move or send your funds anywhere. Only you can.",
  "Trade with leverage, borrow, or touch any other asset or pool.",
  "Change your limits, extend its own copying period, or stop you pausing the vault.",
];
const RISKS = [
  "The leader can make losing trades within your limits. Past signals say nothing about future ones.",
  "Sigmax has no automatic stop-loss. To stop copying, pause the vault; to leave, withdraw. Both work at any time.",
  "The enclave runs in software mode: signals are hidden from the chain, not from its operator. Hardware attestation comes later.",
  "The contracts are not audited yet, and this runs on Stellar Testnet, where assets have no value.",
];

/** Step 3: a plain account of what signing allows, before anything is signed. */
export function ReviewStep({
  leader,
  form,
  amount,
  symbol,
  example,
}: {
  leader: string;
  form: PolicyForm;
  amount: string;
  symbol: string;
  example: Example | null;
}) {
  const days = Number(form.days.trim());
  const ends = formatDateTime(nowSecs() + days * DAY_SECS);
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="review-title">
        <h2 id="review-title" className="text-xl font-semibold tracking-tight">
          Check before you sign
        </h2>
        <p className="mt-1 max-w-[65ch] text-muted-foreground">
          You will sign two transactions: one creates your vault with these limits, the next moves your deposit into it. Each costs a small XLM network fee.
        </p>
        <dl className="mt-5 grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2">
          <Row term="Leader you copy">
            <Address value={leader} avatar explorer={false} />
          </Row>
          <Row term="Deposit">
            <span className="tabular-nums" data-testid="review-deposit">
              {amount} {symbol}
            </span>
          </Row>
          {LIMITS.filter((l) => l.key !== "days").map((l) => (
            <Row key={l.key} term={l.label}>
              <span className="tabular-nums">{limitText(l.key, form)}</span>
            </Row>
          ))}
          <Row term="Copying ends">
            <span className="tabular-nums">
              {ends} <span className="text-muted-foreground">({limitText("days", form)})</span>
            </span>
          </Row>
        </dl>
        {example && (
          <div className="mt-4">
            <WorkedExample example={example} form={form} amount={amount} symbol={symbol} compact />
          </div>
        )}
      </section>

      <section aria-labelledby="enclave-title" className="grid gap-6 md:grid-cols-2">
        <h2 id="enclave-title" className="sr-only">
          What the enclave can and cannot do with your vault
        </h2>
        <List title="The enclave can" items={CAN} icon="can" />
        <List title="The enclave cannot" items={CANNOT} icon="cannot" />
      </section>

      <section aria-labelledby="risk-title" className="rounded-xl border border-warning/30 bg-warning/5 p-5">
        <h2 id="risk-title" className="flex items-center gap-2 font-semibold">
          <TriangleAlertIcon className="size-4 text-warning" aria-hidden="true" />
          What can go wrong
        </h2>
        <ul className="mt-3 flex flex-col gap-2 text-sm text-muted-foreground">
          {RISKS.map((r) => (
            <li key={r} className="flex gap-2">
              <span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 bg-card px-4 py-3">
      <dt className="text-sm text-muted-foreground">{term}</dt>
      <dd className="min-w-0 text-right text-sm font-medium">{children}</dd>
    </div>
  );
}

function List({ title, items, icon }: { title: string; items: string[]; icon: "can" | "cannot" }) {
  const Icon = icon === "can" ? CheckIcon : XIcon;
  return (
    <div>
      <h3 className="font-semibold">{title}</h3>
      <ul className="mt-3 flex flex-col gap-2.5 text-sm">
        {items.map((t) => (
          <li key={t} className="flex gap-2.5">
            <Icon className={icon === "can" ? "mt-0.5 size-4 shrink-0 text-success" : "mt-0.5 size-4 shrink-0 text-danger"} aria-hidden="true" />
            <span className="text-muted-foreground">{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
