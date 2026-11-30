import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import nodeCrypto from "node:crypto";
const require = createRequire(import.meta.url);
const ece = require("http_ece");
const root = (process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "");
const worker = (await import(`${root}/worker/reminder-worker.js`)).default;
const push = await import(`${root}/functions/api/push.js`);
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; process.stdout.write(`${c ? "PASS" : "FAIL"} ${l} ${x}\n`); };
const GIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const b64u = (b) => Buffer.from(b).toString("base64url");
const phone = nodeCrypto.createECDH("prime256v1"); phone.generateKeys(); const phoneAuth = nodeCrypto.randomBytes(16);
const ENDPOINT = "https://web.push.apple.com/QGuQyavXutnMH_phone";
const db = { keys: [], subs: [], log: [], logId: 1, settings: [{ user_id: GIL, email: "gil@example.com", first_name: "Gilbert", email_reminders: false, reminder_lead_days: 3, timezone: "Australia/Sydney", overdue_nudges: true }],
  bills: [{ id: "b1", client_bill_id: "c-optus", biller: "Optus", amount: 75, due_date: new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date()), status: "unpaid", payment_method: "unknown", debit_missed: false, user_id: GIL, household_id: null }] };
const delivered = []; let pushStatus = 201; const emails = []; const logs = [];
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), m = opts.method || "GET", q = u.searchParams;
  if (u.hostname === "web.push.apple.com") { delivered.push({ headers: opts.headers, body: Buffer.from(opts.body) }); return new Response(null, { status: pushStatus }); }
  if (u.hostname === "api.resend.com") { emails.push(JSON.parse(opts.body)); return j({ id: "e" }); }
  if (u.pathname === "/auth/v1/user") return opts.headers.Authorization === "Bearer good" ? j({ id: GIL }) : j({}, 401);
  if (u.pathname === "/rest/v1/push_keys") { if (m === "POST") { if (!db.keys.length) db.keys.push(JSON.parse(opts.body)); return new Response(null, { status: 201 }); } return j(db.keys.map((k) => ({ public_key: k.public_key, private_jwk: k.private_jwk }))); }
  if (u.pathname === "/rest/v1/push_subscriptions") {
    const ep = q.get("endpoint")?.slice(3), id = q.get("id")?.slice(3), uid = q.get("user_id")?.slice(3);
    const sel = (r) => (!ep || r.endpoint === decodeURIComponent(ep)) && (!id || r.id === decodeURIComponent(id)) && (!uid || r.user_id === decodeURIComponent(uid));
    if (m === "GET") return j(db.subs.filter(sel));
    if (m === "DELETE") { db.subs = db.subs.filter((r) => !sel(r)); return new Response(null, { status: 204 }); }
    if (m === "POST") { db.subs.push({ id: `s${db.subs.length + 1}`, failure_count: 0, ...JSON.parse(opts.body) }); return new Response(null, { status: 201 }); }
    if (m === "PATCH") { db.subs.filter(sel).forEach((r) => Object.assign(r, JSON.parse(opts.body))); return new Response(null, { status: 204 }); }
  }
  if (u.pathname === "/rest/v1/user_settings") return j(db.settings);
  if (u.pathname === "/rest/v1/household_members") return j([]);
  if (u.pathname === "/rest/v1/bills") return j(db.bills.filter((b) => b.status === "unpaid"));
  if (u.pathname === "/rest/v1/reminder_log" && m === "POST") { const out = []; for (const r of JSON.parse(opts.body)) { if (db.log.some((x) => x.bill_id === r.bill_id && x.stage === r.stage && x.channel === r.channel && x.due_date === r.due_date)) continue; const row = { id: db.logId++, ...r }; db.log.push(row); out.push(row); } return j(out, 201); }
  if (u.pathname === "/rest/v1/reminder_log" && m === "DELETE") { const ids = q.get("id").slice(4, -1).split(",").map(Number); db.log = db.log.filter((x) => !ids.includes(x.id)); return new Response(null, { status: 204 }); }
  return j({ message: `unmocked ${m} ${u.pathname}` }, 500);
};
for (const k of ["log", "error"]) console[k] = (...a) => logs.push(a.map(String).join(" "));
const env = { SUPABASE_SERVICE_ROLE_KEY: "k", VITE_SUPABASE_ANON_KEY: "a", RESEND_API_KEY: "r", RESEND_FROM_EMAIL: "Cleared <reminders@ogbara.com.au>" };
const api = (method, path, body, token = "good") => push[{ GET: "onRequestGet", POST: "onRequestPost", DELETE: "onRequestDelete" }[method]]({ request: new Request(`https://cleared.ogbara.com.au${path}`, { method, headers: { Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }), env });
const decrypt = (buf) => JSON.parse(ece.decrypt(buf, { version: "aes128gcm", privateKey: phone, authSecret: phoneAuth }).toString());

// API
let r = await api("GET", "/api/push", null, "nope"); ok(r.status === 401, "sign-in required");
r = await api("GET", "/api/push"); const k1 = (await r.json()).publicKey;
r = await api("GET", "/api/push"); const k2 = (await r.json()).publicKey;
ok(k1 && k1 === k2 && db.keys.length === 1 && Buffer.from(k1, "base64url").length === 65, "key pair created once, then reused; public key is a 65-byte P-256 point");
r = await api("POST", "/api/push", { subscription: { endpoint: "https://evil.example.com/x", keys: { p256dh: b64u(phone.getPublicKey()), auth: b64u(phoneAuth) } } });
ok(r.status === 400 && db.subs.length === 0, "subscription to an unknown push service is refused");
r = await api("POST", "/api/push", { subscription: { endpoint: ENDPOINT, keys: { p256dh: b64u(phone.getPublicKey()), auth: b64u(phoneAuth) } } });
ok(r.ok && db.subs.length === 1 && db.subs[0].user_id === GIL, "iPhone subscription saved");
r = await api("POST", "/api/push?test=1", { endpoint: ENDPOINT });
ok(r.ok && delivered.length === 1 && decrypt(delivered[0].body).body.startsWith("Notifications are working"), "test notification arrives and decrypts on the phone", decrypt(delivered[0].body).body);
const h = delivered[0].headers;
ok(h["Content-Encoding"] === "aes128gcm" && /^vapid t=.+, k=/.test(h.Authorization) && h.TTL === "86400", "sent with aes128gcm encoding, VAPID header and a TTL");

// Daily run: email off, notifications on -> push only
delivered.length = 0;
const run = async () => { const w = []; await worker.scheduled({ scheduledTime: Date.now(), cron: "0 22 * * *" }, env, { waitUntil: (p) => w.push(p) }); await Promise.all(w); };
await run();
const msg = delivered[0] && decrypt(delivered[0].body);
ok(delivered.length === 1 && emails.length === 0, "email reminders off + notifications on: notification only");
ok(msg?.title === "Cleared" && /1 bill due today · Optus/.test(msg.body) && msg.url === "/?bill=c-optus", "notification says what's due and opens that bill", JSON.stringify(msg));
await run();
ok(delivered.length === 1, "not repeated on a second run");
// email on too -> email sent, push not repeated
db.settings[0].email_reminders = true;
await run();
ok(emails.length === 1 && delivered.length === 1, "turning email on later sends the email; the notification isn't repeated");
// device gone -> removed, records released
db.bills.push({ ...db.bills[0], id: "b2", client_bill_id: "c-agl", biller: "AGL" });
pushStatus = 410;
await run();
ok(db.subs.length === 0, "a phone that's no longer subscribed (410) is removed");
ok(!db.log.some((x) => x.bill_id === "b2" && x.channel === "push") && db.log.some((x) => x.bill_id === "b2" && x.channel === "email"), "its notification record is released; the email still went out");
// sign-out / turn off
pushStatus = 201;
await api("POST", "/api/push", { subscription: { endpoint: ENDPOINT, keys: { p256dh: b64u(phone.getPublicKey()), auth: b64u(phoneAuth) } } });
await api("DELETE", "/api/push", { endpoint: ENDPOINT });
ok(db.subs.length === 0, "turning off removes the device");
ok(!logs.join("\n").includes("@example.com") && !logs.join("\n").includes("QGuQ"), "no email addresses or device addresses in logs");
process.stdout.write(fails ? `\n${fails} FAILED\n` : "\nall passed\n");
process.exitCode = fails ? 1 : 0;
