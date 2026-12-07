/**
 * The production build under its own Content-Security-Policy: deep links load (SPA fallback), no
 * `securitypolicyviolation` event fires, nothing logs an error, the wallet picker opens (every
 * wallet module loaded) and a modal (the mobile menu Sheet) opens and locks scrolling, neither
 * injecting a <style> element. Run it against `vite preview`:
 *
 *   VITE_RELAY_URL=http://localhost:8790 pnpm --filter @sigmax/stellar-web build
 *   pnpm --filter @sigmax/stellar-web preview --port 5190
 *   WEB_URL=http://localhost:5190 E2E_JOURNEYS=csp pnpm e2e:web
 *
 * Not in the default run: a development server sends no CSP, so it would prove nothing there.
 */

import type { Journey } from "../harness.js";

const PATHS = [
  "/",
  "/leaders",
  "/leaders/GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO/follow",
  "/portfolio/CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72",
  "/studio",
  "/network",
  "/no-such-page",
];

const RECORD_VIOLATIONS = `window.__cspViolations = [];
document.addEventListener("securitypolicyviolation", (e) => {
  window.__cspViolations.push(e.violatedDirective + " blocked " + (e.blockedURI || "inline") + (e.sample ? " (" + e.sample + ")" : ""));
});`;

export const cspJourney: Journey = {
  name: "csp",
  description: "production preview under its CSP: deep links, no violations, modal opens",
  optIn: true,
  async run(h) {
    for (const width of [1280, 390] as const) {
      const ctx = await h.context(width, { wallet: false });
      await ctx.addInitScript({ content: RECORD_VIOLATIONS });
      let where = "";
      const page = await h.page(ctx, () => where);
      const violations = async () => (await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)) ?? [];

      const meta = await (await page.request.get(`${h.baseUrl}/`)).text();
      if (!/http-equiv="Content-Security-Policy"/.test(meta)) h.fail(`csp ${width}px`, "the page sends no CSP meta tag: is WEB_URL a production build?");

      for (const path of PATHS) {
        where = `csp ${width}px ${path}`;
        const res = await page.goto(`${h.baseUrl}${path}`, { waitUntil: "domcontentloaded" });
        if (res?.status() !== 200) h.fail(where, `hard load answered HTTP ${res?.status()}`);
        await page.locator("main h1").first().waitFor({ timeout: 30_000 });
        if (path === "/") {
          await page.waitForFunction(() => document.querySelectorAll('[data-testid^="proof-"][data-state="loading"]').length === 0, undefined, { timeout: 90_000 });
        }
        for (const v of await violations()) h.fail(where, `CSP violation: ${v}`);
      }

      // The wallet picker: our own dialog (the kit's modal would inject a <style>), its icons
      // self-hosted, every wallet module loaded to detect it, all under the CSP.
      where = `csp ${width}px wallet picker`;
      await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
      await page.locator("main h1").first().waitFor();
      await page.locator('main [data-testid="wallet-connect"]').first().click();
      const picker = page.locator('[data-testid="wallet-picker"]');
      await picker.waitFor({ timeout: 10_000 }).catch(() => h.fail(where, "Connect did not open the wallet picker"));
      await page
        .waitForFunction(() => document.querySelectorAll('[data-testid^="wallet-option-"][data-availability="checking"]').length === 0, undefined, { timeout: 10_000 })
        .catch(() => h.fail(where, "a wallet stayed on 'Checking…'"));
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('[data-testid="wallet-picker"] img')].every((i) => i.complete && i.naturalWidth > 0), undefined, { timeout: 10_000 }).catch(() => h.fail(where, "a wallet icon did not load"));
      await page.waitForTimeout(400); // the open transition
      const styles = await page.evaluate(() => document.querySelectorAll("style").length);
      if (styles > 0) h.fail(where, `${styles} <style> element(s) in the document with the picker open`);
      const listed = await page.$$eval('[data-testid^="wallet-option-"]', (els) => els.map((e) => e.getAttribute("data-testid")!.slice(14)));
      console.log(`  picker (${width}px): ${listed.join(", ")}`);
      await h.checkA11y(page, where);
      if (width === 390) await h.checkNoSideScroll(page, where);
      await h.shot(page, `csp-${width}-wallet-picker`, { fullPage: false });
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "detached" });
      for (const v of await violations()) h.fail(where, `CSP violation: ${v}`);

      if (width === 390) {
        where = `csp ${width}px mobile menu`;
        await page.goto(`${h.baseUrl}/`, { waitUntil: "domcontentloaded" });
        await page.locator("main h1").first().waitFor();
        await page.locator('[data-testid="mobile-menu"]').click();
        await page.getByRole("dialog").waitFor();
        await page.waitForTimeout(400); // the open transition
        const state = await page.evaluate(() => ({
          styles: document.querySelectorAll("style").length,
          lock: `html ${getComputedStyle(document.documentElement).overflow}, body ${getComputedStyle(document.body).overflow}`,
        }));
        console.log(`  menu open: <style> elements ${state.styles}; scroll lock (CSSOM): ${state.lock}`);
        if (state.styles > 0) h.fail(where, `${state.styles} <style> element(s) in the document`);
        await h.shot(page, `csp-${width}-menu-open`);
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        for (const v of await violations()) h.fail(where, `CSP violation: ${v}`);
      }
      await ctx.close();
    }

    // First load in the dark theme: the external init script sets the class, and the CSP allows it.
    const dark = await h.context(1280, { wallet: false, colorScheme: "dark" });
    await dark.addInitScript({ content: RECORD_VIOLATIONS });
    const where = "csp 1280px dark first load";
    const page = await h.page(dark, () => where);
    await page.goto(`${h.baseUrl}/`, { waitUntil: "domcontentloaded" });
    await page.locator("main h1").first().waitFor({ timeout: 30_000 });
    if (!(await page.evaluate(() => document.documentElement.classList.contains("dark")))) h.fail(where, "<html> has no dark class on first load");
    const themeColor = await page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute("content"));
    if (themeColor !== "#0c0f12") h.fail(where, `theme-color is ${themeColor} on a dark first load`);
    const found = (await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)) ?? [];
    for (const v of found) h.fail(where, `CSP violation: ${v}`);
    await dark.close();
  },
};
