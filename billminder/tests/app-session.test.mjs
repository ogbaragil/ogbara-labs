// Phase 4a: a temporary server problem during session refresh must not sign
// the user out; a rejected refresh token must. Unexpected errors are reported.
import { device } from "./harness.mjs";
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };

const d = await device("gil", "tok-gil");
await d.addBill({ biller: "Optus", amount: 75 });
const orig = d.w.fetch; let refreshStatus = 503; const reports = [];
d.w.fetch = async (path, opts = {}) => {
  const p = String(path);
  if (p.startsWith("/api/auth/refresh")) return new Response(JSON.stringify({ error: "x" }), { status: refreshStatus });
  if (p.startsWith("/api/client-errors")) { reports.push({ headers: opts.headers, body: JSON.parse(opts.body) }); return new Response(null, { status: 204 }); }
  return orig(path, opts);
};
d.run("state.auth.expiresAt = Date.now() - 1000; saveAuth()");
await d.run("ensureFreshSession()"); d.run("updateAuthGate()");
ok(d.run("Boolean(state.auth)") && !d.w.document.querySelector("#appShell").hidden && d.run("state.bills.length") === 1, "server error during refresh: still signed in, app and bills still shown");
refreshStatus = 429; await d.run("ensureFreshSession()");
ok(d.run("Boolean(state.auth)"), "rate-limited refresh: still signed in");
refreshStatus = 401; await d.run("ensureFreshSession()"); d.run("updateAuthGate()");
ok(!d.run("Boolean(state.auth)") && d.w.document.querySelector("#appShell").hidden, "rejected refresh token: signed out");

// error reporting
const e = await device("err", "tok-gil");
const o2 = e.w.fetch; const sent = [];
e.w.fetch = async (path, opts = {}) => { if (String(path).startsWith("/api/client-errors")) { sent.push(JSON.parse(opts.body)); return new Response(null, { status: 204 }); } return o2(path, opts); };
e.w.history.replaceState({}, "", "/?bill=secret-id");
for (let i = 0; i < 8; i += 1) e.w.__clearedReportError(`boom ${i}`, "Error: boom\n at x");
e.w.__clearedReportError("boom 0", "dup");
ok(sent.length === 5, "at most 5 reports per page load, duplicates skipped", sent.length);
ok(sent[0].path === "/" && !JSON.stringify(sent).includes("secret-id") && /^cleared-/.test(sent[0].version), "sends path without the query string, plus app version", JSON.stringify(sent[0]));
const f = await device("signedout");
const o3 = f.w.fetch; let called = false;
f.w.fetch = async (path, opts = {}) => { if (String(path).startsWith("/api/client-errors")) called = true; return o3(path, opts); };
f.w.__clearedReportError("x", "y");
ok(!called, "nothing is reported when signed out");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
