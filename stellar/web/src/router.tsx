import { createRouter } from "@tanstack/react-router";

import { createQueryClient } from "@/lib/queries";

import { routeTree } from "./routeTree.gen";
import { RouteError } from "./routes/__root";

export const queryClient = createQueryClient();

export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  // Data comes from TanStack Query; the router's own cache would only duplicate it.
  defaultPreloadStaleTime: 0,
  defaultErrorComponent: RouteError,
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
