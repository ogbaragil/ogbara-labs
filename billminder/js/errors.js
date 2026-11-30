/* Cleared — Error reporting (Phase 4a). Loaded FIRST so it also catches
   errors while the other scripts load. When someone is signed in, unexpected
   errors are sent to /api/client-errors (at most 5 per page load, each
   distinct message once) and kept for 30 days in the client_errors table.
   Only the message, stack, page path (no query string) and app version are
   sent — never bill data. Self-contained: it doesn't rely on the other
   scripts having loaded. */
"use strict";

const APP_VERSION = "cleared-31";

(function setupErrorReporting() {
  const sentMessages = new Set();
  let reportsLeft = 5;

  function sessionToken() {
    try {
      const raw = localStorage.getItem("cleared:auth") || sessionStorage.getItem("cleared:auth");
      const auth = raw ? JSON.parse(raw) : null;
      return auth && auth.accessToken && Number(auth.expiresAt || 0) > Date.now() ? auth.accessToken : "";
    } catch {
      return "";
    }
  }

  function report(message, stack) {
    const text = String(message || "Unknown error").slice(0, 300);
    if (reportsLeft <= 0 || sentMessages.has(text)) return;
    const token = sessionToken();
    if (!token) return;
    sentMessages.add(text);
    reportsLeft -= 1;
    fetch("/api/client-errors", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: text, stack: String(stack || "").slice(0, 2000), path: location.pathname, version: APP_VERSION })
    }).catch(() => {});
  }

  window.addEventListener("error", (event) => {
    // Ignore failed image/script loads (event.error is empty for those).
    if (!event.error && !event.message) return;
    report(event.message || event.error?.message, event.error?.stack);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    // Network blips while offline aren't bugs.
    if (reason instanceof TypeError && /fetch|network|load failed/i.test(String(reason.message))) return;
    report(reason?.message || String(reason), reason?.stack);
  });
  window.__clearedReportError = report;
})();
