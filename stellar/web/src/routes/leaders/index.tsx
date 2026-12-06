import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { SearchIcon, SearchXIcon, UsersIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { LeaderDirectory } from "@/components/leaders/LeaderDirectory";
import { IndexingState } from "@/components/leaders/IndexingState";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { filterLeaders, isIndexing, isLeaderSort, LEADER_SORTS, sortLeaders, type LeaderSort } from "@/lib/leaders";
import { titled } from "@/lib/meta";
import { useLeaders } from "@/lib/queries";

export interface LeadersSearch {
  q?: string;
  sort?: LeaderSort;
}

export const Route = createFileRoute("/leaders/")({
  head: titled("Leaders"),
  validateSearch: (s: Record<string, unknown>): LeadersSearch => ({
    q: typeof s.q === "string" && s.q.trim() ? s.q.slice(0, 64) : undefined,
    sort: isLeaderSort(s.sort) && s.sort !== "followers" ? s.sort : undefined,
  }),
  component: LeadersPage,
});

function LeadersPage() {
  const { q = "", sort = "followers" } = Route.useSearch();
  const navigate = useNavigate({ from: "/leaders/" });
  const leaders = useLeaders();
  const refetch = leaders.refetch;
  const onReady = useCallback(() => void refetch(), [refetch]);

  // The box holds its own text, so typing never waits on the router; the URL follows it.
  const [text, setText] = useState(q);
  const shown = useMemo(() => (leaders.data ? sortLeaders(filterLeaders(leaders.data, text), sort) : []), [leaders.data, text, sort]);
  const setSearch = (next: LeadersSearch) => {
    if (next.q !== undefined) setText(next.q);
    void navigate({ search: (s) => ({ ...s, ...next, q: next.q === undefined ? s.q : next.q.trim() ? next.q : undefined }), replace: true });
  };

  return (
    <Page>
      <PageHeader
        title="Leaders"
        description="Every leader is a Stellar account that commits sealed signals on-chain. Pick one to see what their signals did, then copy them from a vault you own."
        actions={
          <ButtonLink to="/studio" variant="outline">
            Become a leader
          </ButtonLink>
        }
      />

      {leaders.isPending ? (
        <LoadingState label="Loading leaders…" rows={5} />
      ) : leaders.isError ? (
        isIndexing(leaders.error) ? (
          <IndexingState onReady={onReady} />
        ) : (
          <ErrorState title="The leader list could not be loaded" error={leaders.error} onRetry={() => void refetch()} />
        )
      ) : leaders.data.length === 0 ? (
        <EmptyState
          icon={UsersIcon}
          headingLevel={2}
          title="No leader has published yet"
          description="Leaders appear here after their first signal is committed on Stellar. You could be the first: your signal is sealed in your browser before it leaves."
          action={<ButtonLink to="/studio">Become a leader</ButtonLink>}
        />
      ) : (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <Field className="w-full md:max-w-sm">
              <FieldLabel htmlFor="leader-search" className="sr-only">
                Search leaders by address
              </FieldLabel>
              <InputGroup>
                <InputGroupAddon>
                  <SearchIcon aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  id="leader-search"
                  type="search"
                  name="q"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Search by address, e.g. GB4W…"
                  value={text}
                  onChange={(e) => setSearch({ q: e.target.value })}
                  data-testid="leader-search"
                />
              </InputGroup>
            </Field>
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
              <span id="sort-label" className="shrink-0 text-sm text-muted-foreground">
                Sort by
              </span>
              <ToggleGroup
                value={[sort]}
                onValueChange={(v) => v[0] && setSearch({ sort: v[0] === "followers" ? undefined : (v[0] as LeaderSort) })}
                aria-labelledby="sort-label"
                variant="outline"
                spacing={0}
                className="w-full md:w-fit"
              >
                {LEADER_SORTS.map((s) => (
                  <ToggleGroupItem key={s.value} value={s.value} className="flex-1 md:flex-none" data-testid={`sort-${s.value}`}>
                    {s.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          </div>

          {shown.length === 0 ? (
            <EmptyState
              icon={SearchXIcon}
              headingLevel={2}
              title="No leader matches that address"
              description={`No leader's address contains “${text.trim()}”. Check the characters, or paste the whole address from the leader's link.`}
              action={
                <Button variant="outline" onClick={() => setSearch({ q: "" })}>
                  Clear the search
                </Button>
              }
            />
          ) : (
            <LeaderDirectory leaders={shown} all={leaders.data} sort={sort} />
          )}

          <Explainer />
        </div>
      )}
    </Page>
  );
}

const TERMS = [
  ["Signals", "Sealed signals the leader committed to the Signal Registry. The contents stay secret; the commitment and its time are public."],
  ["Vaults following", "Follower vaults whose limits name this leader right now."],
  ["Funds following", "What those vaults hold, valued at the Reflector oracle price."],
  ["Copied trades", "Swaps follower vaults made on this leader's signals, each one a transaction you can open."],
] as const;

/** What the numbers mean, and what is deliberately not shown. */
function Explainer() {
  return (
    <section aria-labelledby="numbers-title" className="mt-4 border-t pt-8">
      <h2 id="numbers-title" className="font-semibold">
        Where these numbers come from
      </h2>
      <dl className="mt-4 grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {TERMS.map(([term, desc]) => (
          <div key={term}>
            <dt className="font-medium">{term}</dt>
            <dd className="mt-1 text-muted-foreground">{desc}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-6 max-w-[70ch] text-sm text-muted-foreground">
        Performance history (profit and loss, win rate) is not shown yet. Sigmax shows only what the chain proves, and a fair performance figure needs
        every fill valued the same way first. Until then, open a leader to see each signal and the trades it caused.
      </p>
    </section>
  );
}
