import { createFileRoute } from "@tanstack/react-router";

import { LiveChecks } from "@/components/network/LiveChecks";
import {
  ContractsSection,
  EnclaveSection,
  GovernanceSection,
  IndexerSection,
  MarketSection,
  RisksSection,
  VerifySection,
} from "@/components/network/Sections";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { titled } from "@/lib/meta";

export const Route = createFileRoute("/network")({
  head: titled("Network"),
  component: NetworkPage,
});

const TOC = [
  { id: "enclave", label: "Enclave" },
  { id: "contracts", label: "Contracts" },
  { id: "governance", label: "Governance" },
  { id: "market", label: "Pool and oracle" },
  { id: "indexer", label: "Relay index" },
  { id: "verify", label: "Verify it yourself" },
  { id: "risks", label: "What can go wrong" },
] as const;

function NetworkPage() {
  return (
    <Page>
      <PageHeader
        title="Network"
        description="Everything that keeps your funds safe runs in contracts on Stellar. Check it yourself: the enclave's key, the contracts' code, who can change them, and the price every trade is held to."
      />
      {/* Phones and tablets: the sections as a wrapping row of links (the sidebar starts at lg). */}
      <nav aria-label="On this page" className="-mt-2 mb-8 lg:hidden" data-testid="network-toc-mobile">
        <ul className="flex flex-wrap gap-2 text-sm">
          {TOC.map((t) => (
            <li key={t.id}>
              <a
                href={`#${t.id}`}
                className="inline-flex min-h-9 items-center rounded-full border bg-card px-3 text-muted-foreground hover:bg-muted/60 hover:text-foreground max-sm:min-h-11"
              >
                {t.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex flex-col gap-12">
        <LiveChecks />
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-[11rem_minmax(0,1fr)]">
          <nav aria-label="On this page" className="hidden lg:block">
            <ul className="sticky top-20 flex flex-col gap-1 border-l text-sm">
              {TOC.map((t) => (
                <li key={t.id}>
                  <a href={`#${t.id}`} className="-ml-px block border-l border-transparent py-1 pl-3 text-muted-foreground hover:border-foreground hover:text-foreground">
                    {t.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="flex min-w-0 flex-col gap-14">
            <EnclaveSection />
            <ContractsSection />
            <GovernanceSection />
            <MarketSection />
            <IndexerSection />
            <VerifySection />
            <RisksSection />
          </div>
        </div>
      </div>
    </Page>
  );
}
