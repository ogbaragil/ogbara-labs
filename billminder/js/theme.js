/* Cleared — theme (Phase 5a).
   Loaded in <head> WITHOUT defer so the right theme is set before the first
   paint (no white flash in dark mode). The choice is a per-device setting in
   localStorage ("cleared:theme": system | light | dark); it isn't synced and
   survives sign-out. */
"use strict";
const THEME_KEY = "cleared:theme";
const THEME_COLORS = { light: "#f4f5f7", dark: "#0b1120" };

function themePref() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch { return "system"; }
}

function systemPrefersDark() {
  try { return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches); } catch { return false; }
}

function effectiveTheme(pref = themePref()) {
  return pref === "system" ? (systemPrefersDark() ? "dark" : "light") : pref;
}

function applyTheme(pref = themePref()) {
  const root = document.documentElement;
  if (pref === "system") delete root.dataset.theme; else root.dataset.theme = pref;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLORS[effectiveTheme(pref)]);
}

function setThemePref(pref) {
  const value = pref === "light" || pref === "dark" ? pref : "system";
  try { if (value === "system") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, value); } catch { /* private mode: still applies for this visit */ }
  applyTheme(value);
}

applyTheme();
try {
  // Keep the status-bar colour in step when the phone switches light/dark.
  window.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => { if (themePref() === "system") applyTheme("system"); });
} catch { /* older browsers: the CSS still follows the phone */ }
