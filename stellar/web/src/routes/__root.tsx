import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Link, Outlet, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { CompassIcon } from "lucide-react";
import { useEffect } from "react";

import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page } from "@/components/sigmax/PageHeader";
import { SiteFooter } from "@/components/sigmax/SiteFooter";
import { SiteHeader } from "@/components/sigmax/SiteHeader";
import { EmptyState, ErrorState } from "@/components/sigmax/states";
import { WalletNotice } from "@/components/sigmax/WalletNotice";
import { Button } from "@/components/ui/button";
import { pageTitle, SITE_TITLE } from "@/lib/meta";

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({ meta: [{ title: SITE_TITLE }] }),
  component: RootLayout,
  notFoundComponent: NotFound,
});

function RootLayout() {
  return (
    <>
      <HeadContent />
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <div className="flex min-h-dvh flex-col">
        <SiteHeader />
        <WalletNotice />
        <main id="main" tabIndex={-1} className="flex flex-1 flex-col outline-none">
          <Outlet />
        </main>
        <SiteFooter />
      </div>
    </>
  );
}

/** Any URL no route matches. Rendered inside the layout, so navigation stays available. */
export function NotFound() {
  useDocumentTitle(pageTitle("Page not found"));
  return (
    <Page narrow>
      <EmptyState
        icon={CompassIcon}
        headingLevel={1}
        title="This page does not exist"
        description="The link may be mistyped, or the page has moved. Leaders and vaults are found by their Stellar address."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <ButtonLink to="/leaders">Find a leader</ButtonLink>
            <ButtonLink to="/" variant="outline">
              Go to the home page
            </ButtonLink>
          </div>
        }
      />
    </Page>
  );
}

/** A route threw while loading or rendering. Offers a retry that re-runs the route. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  useDocumentTitle(pageTitle("Something went wrong"));
  return (
    <Page narrow>
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">This page did not load</h1>
      <ErrorState
        title="The page stopped with an error"
        error={error}
        onRetry={() => {
          reset();
          void router.invalidate();
        }}
      />
      <p className="mt-4 text-sm text-muted-foreground">
        Your funds are not affected: they stay in your vault whatever this page does.{" "}
        <Link to="/" className="underline underline-offset-4">
          Go to the home page
        </Link>
        .
      </p>
    </Page>
  );
}

/** For the two screens that have no route of their own to carry a `head` title. */
function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
