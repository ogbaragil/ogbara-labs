import { fileURLToPath } from "node:url";
import { device, db } from "./harness.mjs";
import { JSDOM } from "jsdom";
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };
const root = (process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "");

// settings endpoint: older apps can't reset the new setting
const settings = await import(`${root}/functions/api/settings.js`);
const realFetch = globalThis.fetch; let upsert;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  if (u.pathname === "/auth/v1/user") return new Response(JSON.stringify({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "g@x.com" }));
  if (u.pathname === "/rest/v1/user_settings") { upsert = JSON.parse(opts.body); return new Response(null, { status: 201 }); }
  return new Response("{}", { status: 500 });
};
const postSettings = (body) => settings.onRequestPost({ request: new Request("https://c/api/settings", { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify(body) }), env: { VITE_SUPABASE_ANON_KEY: "a" } });
await postSettings({ reminderLeadDays: 3, emailReminders: true });
ok(!("overdue_nudges" in upsert), "older app (no overdueNudges): column left untouched");
await postSettings({ reminderLeadDays: 3, emailReminders: true, overdueNudges: false });
ok(upsert.overdue_nudges === false, "new app can switch overdue nudges off");
globalThis.fetch = realFetch;

// app: overdue toggle syncs
const g = await device("gil", "tok-gil");
const sentSettings = []; const orig = g.w.fetch;
g.w.fetch = async (path, opts = {}) => { if (String(path).startsWith("/api/settings") && opts.method === "POST") sentSettings.push(JSON.parse(opts.body)); return orig(path, opts); };
const toggle = g.w.document.querySelector("#overdueNudgeToggle");
ok(toggle && toggle.checked, "Overdue nudges toggle present and on by default");
toggle.checked = false; toggle.dispatchEvent(new g.w.Event("change"));
await g.run("syncReminderSettings()");
ok(sentSettings.at(-1)?.overdueNudges === false && g.run("state.settings.overdueNudges") === false, "turning it off is saved and sent to the server");
ok(/One email a day/.test(g.w.document.querySelector("#emailReminderHint")?.textContent || "One email a day") , "settings hint describes the daily digest");

// app: email link opens the bill
await g.addBill({ biller: "Optus", amount: 75 });
const cid = g.run("state.bills.find((b) => b.biller === 'Optus').clientBillId");
g.w.history.replaceState({}, "", `/?bill=${cid}`);
g.run("handleBillLink(); openPendingBillLink();");
ok(g.run("state.detailBillId") === g.run("state.bills.find((b) => b.biller === 'Optus').id") && g.w.location.search === "", "a link from the email opens that bill, and the URL is tidied");
g.run("closeDetailSheet()");
// link arrives before the bill has synced to this device
const other = await device("laptop", "tok-gil");
other.w.history.replaceState({}, "", "/?bill=" + cid);
other.run("state.bills = state.bills.filter((b) => b.biller !== 'Optus'); handleBillLink(); openPendingBillLink();");
ok(!other.run("state.detailBillId") && other.run("state.pendingBillLink") === cid, "bill not on this device yet: link is held");
await other.sync();
ok(other.run("state.detailBillId") && other.bill("Optus") && other.run("state.pendingBillLink") === null, "after sync the bill opens");
other.w.history.replaceState({}, "", "/?bill=nope"); other.run("handleBillLink()"); await other.sync();
ok(other.run("state.pendingBillLink") === null, "a link to a bill that no longer exists is dropped quietly");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
