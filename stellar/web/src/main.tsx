import "./polyfills";
import "./styles.css";

import { CSPProvider } from "@base-ui/react/csp-provider";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { Toaster } from "@/components/ui/toast";
import { WalletPicker } from "@/components/wallet/WalletPicker";
import { WalletProvider } from "@/lib/wallet/WalletProvider";

import { queryClient, router } from "./router";

// `disableStyleElements`: Base UI then never renders a <style> element (ScrollArea, Select), so
// the production CSP keeps `style-src 'self'` with no exception. Its scroll lock and positioning
// write through the CSSOM, which CSP does not govern.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CSPProvider disableStyleElements>
      <QueryClientProvider client={queryClient}>
        <WalletProvider>
          <Toaster>
            <RouterProvider router={router} />
            <WalletPicker />
          </Toaster>
        </WalletProvider>
      </QueryClientProvider>
    </CSPProvider>
  </StrictMode>,
);
