import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
const root = (process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "");
const rawHtml = readFileSync(`${root}/index.html`, "utf8");
// Load the app's own scripts exactly as index.html lists them, in order.
const scriptSrcs = [...rawHtml.matchAll(/<script[^>]*src="([^"?]+)[^"]*"[^>]*><\/script>/g)].map((m) => m[1]);
const html = rawHtml.replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, "");
const appScripts = scriptSrcs.map((src) => readFileSync(`${root}/${src}`, "utf8"));
const fns = {
  bills: await import(`${root}/functions/api/bills.js`),
  documents: await import(`${root}/functions/api/documents.js`)
};
const env = { VITE_SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc", VITE_SUPABASE_URL: "https://x.supabase.co" };

/* ---------------- in-memory Supabase ---------------- */
export const USERS = { "tok-gil": { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "gil@x.com" }, "tok-amanda": { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", email: "amanda@x.com" } };
export const db = { bills: [], deletions: [], members: [] };
const uidFor = (h) => USERS[(h?.Authorization || "").replace("Bearer ", "")]?.id || null;
const hhOf = (uid) => db.members.find((m) => m.user_id === uid)?.household_id || null;
const visible = (r, uid) => r.user_id === uid || (r.household_id && hhOf(uid) === r.household_id);
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
function filterRows(rows, params) {
  for (const [k, v] of params) {
    if (["select", "order", "limit", "offset"].includes(k)) continue;
    if (v.startsWith("eq.")) rows = rows.filter((r) => String(r[k]) === decodeURIComponent(v.slice(3)));
    else if (v.startsWith("in.")) { const ids = v.slice(4, -1).split(",").map((s) => decodeURIComponent(s.replace(/^"|"$/g, ""))); rows = rows.filter((r) => ids.includes(String(r[k]))); }
    else if (v.startsWith("gte.")) rows = rows.filter((r) => r[k] >= decodeURIComponent(v.slice(4)));
  }
  const off = +(params.get("offset") || 0), lim = +(params.get("limit") || 1000);
  return rows.slice(off, off + Math.min(lim, 1000));
}
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)); const m = opts.method || "GET"; const uid = uidFor(opts.headers);
  if (u.pathname === "/auth/v1/user") return uid ? j(Object.values(USERS).find((x) => x.id === uid)) : j({}, 401);
  if (u.pathname === "/rest/v1/household_members") return j(filterRows(db.members, u.searchParams));
  if (u.pathname === "/rest/v1/bills" && m === "GET") return j(filterRows(db.bills.filter((r) => visible(r, uid)), u.searchParams));
  if (u.pathname === "/rest/v1/bills" && m === "POST") {
    for (const row of JSON.parse(opts.body)) {
      const ok = row.household_id ? hhOf(uid) === row.household_id : row.user_id === uid;
      if (!ok) return j({ message: "RLS" }, 403);
      const i = db.bills.findIndex((r) => r.id === row.id);
      if (i >= 0) { if (!visible(db.bills[i], uid)) return j({ message: "RLS" }, 403); db.bills[i] = { ...db.bills[i], ...row }; } else db.bills.push(row);
    }
    return new Response(null, { status: 201 });
  }
  if (u.pathname === "/rest/v1/bill_deletions") return j(filterRows(db.deletions.filter((d) => d.user_id === uid || (d.household_id && d.household_id === hhOf(uid))), u.searchParams));
  if (u.pathname === "/rest/v1/rpc/delete_bills") {
    const ids = JSON.parse(opts.body).p_client_bill_ids; const hid = hhOf(uid);
    ids.forEach((cid) => db.deletions.push({ client_bill_id: cid, user_id: uid, household_id: hid, deleted_at: new Date().toISOString() }));
    const gone = db.bills.filter((b) => ids.includes(b.client_bill_id) && (hid ? b.household_id === hid : b.user_id === uid));
    db.bills = db.bills.filter((b) => !gone.includes(b));
    return j(gone.map((b) => ({ deleted_client_bill_id: b.client_bill_id, author_id: b.user_id })));
  }
  if (u.pathname.startsWith("/storage/")) return j([]);
  return j({ message: `unmocked ${m} ${u.pathname}` }, 500);
};

/* ---------------- a device = one browser ---------------- */
export async function device(name, token) {
  const dom = new JSDOM(html, { url: "https://cleared.ogbara.com.au/", runScripts: "dangerously", pretendToBeVisual: true });
  const w = dom.window;
  w.crypto.randomUUID = () => crypto.randomUUID();
  w.scrollTo = () => {};
  w.alert = w.confirm = w.prompt = (msg) => { throw new Error(`browser pop-up used: ${msg}`); };
  // The app's own dialogs: record each one and press OK or Cancel per confirmAnswer.
  w.confirmAnswer = true; w.confirmed = []; w.promptAnswer = null;
  new w.MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) {
      if (!n.classList?.contains("ui-dialog")) continue;
      if (w.autoAnswerDialogs === false) continue;
      w.confirmed.push(n.querySelector(".ui-dialog-body")?.textContent || n.querySelector("h2")?.textContent || "");
      const input = n.querySelector(".ui-dialog-input");
      if (input && w.promptAnswer !== null) input.value = w.promptAnswer;
      const cancel = n.querySelector('[data-ui="cancel"]');
      setTimeout(() => (w.confirmAnswer || !cancel ? n.querySelector('[data-ui="ok"]') : cancel).click(), 0);
    }
  }).observe(w.document.body, { childList: true });
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.online = true;
  w.fetch = async (path, opts = {}) => {
    if (!w.online) throw new TypeError("Failed to fetch");
    const url = new URL(String(path), "https://cleared.ogbara.com.au");
    const request = new Request(url, { method: opts.method || "GET", headers: opts.headers, body: opts.body });
    const p = url.pathname;
    if (p === "/api/bills") return fns.bills[{ GET: "onRequestGet", POST: "onRequestPost", DELETE: "onRequestDelete" }[request.method]]({ request, env });
    if (p === "/api/documents") return fns.documents[{ GET: "onRequestGet", POST: "onRequestPost", DELETE: "onRequestDelete" }[request.method]]({ request, env });
    if (p === "/api/settings") return j(request.method === "GET" ? { settings: null } : { ok: true });
    if (p === "/api/household") return j({ household: null, sentInvites: [] });
    if (p.startsWith("/api/auth/login")) { const body = JSON.parse(opts.body); const tok = body.email.startsWith("gil") ? "tok-gil" : "tok-amanda"; return j({ accessToken: tok, refreshToken: "r", expiresAt: Date.now() + 3600e3, email: body.email, userId: USERS[tok].id }); }
    if (p.startsWith("/api/auth/refresh")) return j({ error: "expired" }, 401);
    return j({ error: `unmocked ${p}` }, 500);
  };
  if (token) {
    w.localStorage.setItem("cleared:remember", "1");
    w.localStorage.setItem("cleared:auth", JSON.stringify({ accessToken: token, refreshToken: "r", expiresAt: Date.now() + 3600e3, email: USERS[token].email, userId: USERS[token].id }));
  }
  for (const code of appScripts) { const script = w.document.createElement("script"); script.textContent = code; w.document.body.appendChild(script); }
  const d = {
    name, w,
    run: (code) => w.eval(code),
    async settle() { for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 25)); if (!w.eval("_syncing")) break; } },
    async sync() { await d.settle(); await w.eval("runSync()"); await d.settle(); },
    billers: () => w.eval("state.bills.map((b) => b.biller).sort().join(',')"),
    bill: (biller) => w.eval(`state.bills.find((b) => b.biller === ${JSON.stringify(biller)})`),
    async addBill({ biller, amount, dueDate = "2026-12-20", recurrence = "once", category = "telecom" }) {
      const doc = w.document;
      w.eval("openBillSheet && openBillSheet()");
      doc.querySelector("#billerInput").value = biller;
      doc.querySelector("#amountInput").value = String(amount);
      doc.querySelector("#dueDateInput").value = dueDate;
      doc.querySelector("#recurrenceInput").value = recurrence;
      doc.querySelector("#categoryInput").value = category;
      await w.eval("saveBillFromForm({ preventDefault() {} })");
      await d.sync();
    }
  };
  await d.settle();
  return d;
}
