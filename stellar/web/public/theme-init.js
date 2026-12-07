// Sets the theme before first paint, so a dark page never flashes light. Mirrors resolveTheme and
// applyTheme in src/lib/theme.ts; the storage key is the same as storageKeys.theme.
try {
  var stored = localStorage.getItem("sigmax.theme");
  var dark = stored === "dark" || (stored !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0c0f12" : "#fbfbf9");
} catch (e) {}
