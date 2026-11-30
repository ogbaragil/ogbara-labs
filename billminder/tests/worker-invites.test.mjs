import { fileURLToPath } from "node:url";
const worker = (await import((process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "") + "/worker/reminder-worker.js")).default;
const invite = await import((process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "") + "/functions/api/household/invite.js");
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; process.stdout.write(`${c ? "PASS" : "FAIL"} ${l} ${x}\n`); };
const GIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const db = { invites: [], members: [], households: [], settings: [{ user_id: GIL, first_name: "Gilbert", email: "gil@example.com" }] };
const sent = []; let resendFail = false; const logs = [];
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
const match = (row, q) => [...q].every(([k, v]) => ["select", "order", "limit"].includes(k) ||
  (v.startsWith("eq.") ? String(row[k]) === decodeURIComponent(v.slice(3)) : v === "is.null" ? row[k] == null : v === "is.true" ? row[k] === true :
   v.startsWith("lt.") ? Number(row[k]) < Number(v.slice(3)) : v.startsWith("gte.") ? String(row[k]) >= decodeURIComponent(v.slice(4)) : true));
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), m = opts.method || "GET", q = u.searchParams;
  if (u.hostname === "api.resend.com") { if (resendFail) return j({ name: "x" }, 500); sent.push(JSON.parse(opts.body)); return j({ id: "e" }); }
  if (u.pathname === "/auth/v1/user") return j({ id: GIL, email: "gil@example.com" });
  if (u.pathname === "/rest/v1/household_invites") {
    if (m === "GET") return j(db.invites.filter((r) => match(r, q)));
    if (m === "POST") { const r = JSON.parse(opts.body); db.invites.push({ id: `i${db.invites.length + 1}`, created_at: new Date().toISOString(), emailed_at: null, email_attempts: 0, send_email: false, ...r }); return new Response(null, { status: 201 }); }
    if (m === "PATCH") { const rows = db.invites.filter((r) => match(r, q)); rows.forEach((r) => Object.assign(r, JSON.parse(opts.body))); return j(rows); }
  }
  if (u.pathname === "/rest/v1/household_members") return j(db.members.filter((r) => match(r, q)));
  if (u.pathname === "/rest/v1/households") { const id = "h1"; db.households.push({ id }); return j([{ id }], 201); }
  if (u.pathname === "/rest/v1/user_settings") return j(db.settings.filter((r) => match(r, q)));
  return j({ message: `unmocked ${m} ${u.pathname}` }, 500);
};
for (const k of ["log", "error"]) console[k] = (...a) => logs.push(a.map(String).join(" "));
const env = { SUPABASE_SERVICE_ROLE_KEY: "k", VITE_SUPABASE_ANON_KEY: "a", RESEND_API_KEY: "r", RESEND_FROM_EMAIL: "Cleared <r@ogbara.com.au>" };
const send = (body) => invite.onRequestPost({ request: new Request("https://cleared.ogbara.com.au/api/household/invite", { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify(body) }), env });
const tick = async (cron) => { const w = []; await worker.scheduled({ scheduledTime: Date.now(), cron }, env, { waitUntil: (p) => w.push(p) }); await Promise.all(w); };

let r = await send({ email: "Amanda@Example.com", sendEmail: true }); let b = await r.json();
ok(r.ok && b.emailQueued === true && db.invites[0].send_email === true, "new app: invite created and queued for email");
await tick("*/15 * * * *");
ok(sent.length === 1 && sent[0].to[0] === "amanda@example.com" && sent[0].subject === "Gilbert invited you to share bills on Cleared", "15-minute run emails it", sent[0]?.subject);
ok(sent[0].text.includes(`https://cleared.ogbara.com.au/?invite=${db.invites[0].token}`) && sent[0].html.includes("Accept invitation"), "email carries the invite link");
ok(db.invites[0].emailed_at, "marked as emailed");
await tick("*/15 * * * *");
ok(sent.length === 1, "not sent twice");
// older app doesn't ask for email
r = await send({ email: "other@example.com" }); b = await r.json();
await tick("*/15 * * * *");
ok(b.emailQueued === false && sent.length === 1, "older app: no email sent (link only, as before)");
// revoked before sending
r = await send({ email: "third@example.com", sendEmail: true });
db.invites.at(-1).status = "revoked";
await tick("*/15 * * * *");
ok(sent.length === 1, "revoked invite is never emailed");
// failure then retry
resendFail = true;
r = await send({ email: "fourth@example.com", sendEmail: true });
await tick("*/15 * * * *");
const inv = db.invites.at(-1);
ok(inv.emailed_at === null && inv.email_attempts === 1, "failed send: cleared for retry, attempt counted");
resendFail = false; await tick("*/15 * * * *");
ok(sent.length === 2 && sent[1].to[0] === "fourth@example.com", "retried on the next run");
// daily cap
r = await send({ email: "fifth@example.com", sendEmail: true });
r = await send({ email: "sixth@example.com", sendEmail: true }); b = await r.json();
ok(r.status === 429 && /maximum of 5/.test(b.error), "6th invite in a day is refused", b.error);
// the 15-minute schedule never runs reminders
ok(!logs.some((l) => /\[Reminders\]/.test(l)), "15-minute schedule doesn't run reminders");
ok(!logs.join("\n").includes("@example.com"), "no email addresses in logs");
process.stdout.write(fails ? `\n${fails} FAILED\n` : "\nall passed\n");
process.exitCode = fails ? 1 : 0;
