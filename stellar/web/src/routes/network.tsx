import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";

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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { titled } from "@/lib/meta";
import { NETWORK_TABS, networkTabFor, type NetworkTab } from "@/lib/network";

export const Route = createFileRoute("/network")({
  head: titled("Network"),
  component: NetworkPage,
});

const PANELS: Record<NetworkTab, ReactNode> = {
  enclave: <EnclaveSection />,
  contracts: (
    <>
      <ContractsSection />
      <GovernanceSection />
    </>
  ),
  market: (
    <>
      <MarketSection />
      <IndexerSection />
    </>
  ),
  verify: <VerifySection />,
  risks: <RisksSection />,
};

const isNetworkTab = (v: unknown): v is NetworkTab => NETWORK_TABS.some((t) => t.id === v);

function NetworkPage() {
  const location = useLocation();
  const navigate = useNavigate({ from: Route.fullPath });
  const hash = location.hash.replace(/^#/, "");
  const tab = networkTabFor(hash);
  // A tab chosen here: its strip is already on screen with the panel below, so nothing scrolls.
  // Always consumed by the next effect run, which a tab click always causes (the hash changes).
  const chosen = useRef(false);
  const visit = location.state.__TSR_key ?? location.state.key;

  // A hash from a link (a live check, another page, a shared URL): once its tab has rendered, bring
  // the section into view and move keyboard focus to its heading.
  useEffect(() => {
    if (chosen.current) {
      chosen.current = false;
      return;
    }
    if (!hash) return;
    const titleId = `${hash}-title`;
    const focusTitle = () => document.getElementById(titleId)?.focus({ preventScroll: true });
    let frame = 0;
    let waited = 0;
    /** Until when focus that drops to the page is given back to the heading (0: not now). */
    let holdUntil = 0;
    const arrive = () => {
      const el = document.getElementById(hash);
      // The tab's panel can render a frame or more after the page: wait for the section (about a second at most).
      if (!el) {
        if (++waited < 60) frame = requestAnimationFrame(arrive);
        return;
      }
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      // A frame later: a native fragment link (the live checks) ends by focusing the document, since a
      // section is not focusable, and would undo a focus set now.
      frame = requestAnimationFrame(() => {
        focusTitle();
        holdUntil = performance.now() + 2_000;
      });
    };
    arrive();
    // On a cold load the browser scrolls to the fragment again when the page finishes loading, and
    // that too moves focus to the document: for a short while, and until the reader clicks or types,
    // focus that leaves the heading for nothing goes back to it.
    const onFocusOut = (e: FocusEvent) => {
      if ((e.target as Element | null)?.id !== titleId || e.relatedTarget !== null || performance.now() > holdUntil) return;
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body) focusTitle();
      });
    };
    const release = () => {
      holdUntil = 0;
    };
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("pointerdown", release, true);
    document.addEventListener("keydown", release, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("pointerdown", release, true);
      document.removeEventListener("keydown", release, true);
    };
  }, [hash, visit]);

  const onTab = (next: unknown) => {
    if (!isNetworkTab(next)) return;
    chosen.current = true;
    void navigate({ hash: next, replace: true, resetScroll: false, hashScrollIntoView: false });
  };

  return (
    <Page>
      <PageHeader
        title="Network"
        description="Everything that keeps your funds safe runs in contracts on Stellar."
      />
      <div className="flex flex-col gap-10">
        <LiveChecks />
        <Tabs value={tab} onValueChange={onTab} className="gap-8">
          {/* On phones the tabs scroll sideways inside this strip, never the page. */}
          <div data-scroll-strip className="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] md:-mx-1 md:px-1">
            <TabsList variant="line" aria-label="The evidence" className="h-11 w-max min-w-full justify-start gap-2 p-0 pb-1 sm:h-11">
              {NETWORK_TABS.map((t) => (
                <TabsTrigger key={t.id} value={t.id} className="flex-none px-1" data-testid={`tab-${t.id}`}>
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {NETWORK_TABS.map((t) => (
            <TabsContent key={t.id} value={t.id} className="flex min-w-0 flex-col gap-14 text-base">
              {PANELS[t.id]}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </Page>
  );
}
