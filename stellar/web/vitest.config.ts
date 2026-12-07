import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Unit tests for src/lib (pure logic only; pages are covered by `pnpm e2e:web`). A separate config
// so vitest does not load the app's Vite plugins (router codegen, Tailwind, CSP).
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { global: "globalThis" },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
