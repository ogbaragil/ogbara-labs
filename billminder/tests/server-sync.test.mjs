import { fileURLToPath } from "node:url";
const root = (process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "");
const bills = await import(`${root}/functions/api/bills.js`);
const docs = await import(`${root}/functions/api/documents.js`);
const household = await import(`${root}/functions/api/household.js`);
const accept = await import(`${root}/functions/api/household/accept.js`);
const env = { VITE_SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc", VITE_SUPABASE_URL: "https://x.supabase.co" };
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", PARTNER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", HH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
let calls = [], world = {};
const reset = (w) => { calls = []; world = { household: HH, membersOk: true, bills: [], deletions: [], objects: new Set(), rpc: {}, ...w }; };
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)); const path = u.pathname; const m = opts.method || "GET"; calls.push({ m, url: String(url), body: opts.body });
  if (path === "/auth/v1/user") return opts.headers.Authorization === "Bearer good" ? j({ id: ME, email: "gil@x.com" }) : j({}, 401);
  if (path === "/rest/v1/household_members") return world.membersOk ? j(world.household ? [{ household_id: world.household, role: "member", user_id: ME, email: "gil@x.com" }] : []) : j({ message: "boom" }, 500);
  if (path === "/rest/v1/bills" && m === "GET") {
    const limit = +u.searchParams.get("limit") || 1e9, offset = +u.searchParams.get("offset") || 0;
    let rows = world.bills;
    const cid = u.searchParams.get("client_bill_id"); if (cid?.startsWith("eq.")) rows = rows.filter((r) => r.client_bill_id === cid.slice(3));
    if (cid?.startsWith("in.")) { const ids = cid.slice(4, -1).split(",").map((s) => decodeURIComponent(s.slice(1, -1))); rows = rows.filter((r) => ids.includes(r.client_bill_id)); }
    return j(rows.slice(offset, offset + limit));
  }
  if (path === "/rest/v1/bills" && m === "POST") { world.upserted = JSON.parse(opts.body); return new Response(null, { status: 201 }); }
  if (path === "/rest/v1/bill_deletions") { const cid = u.searchParams.get("client_bill_id"); let ids = world.deletions; if (cid) { const want = cid.slice(4, -1).split(",").map((s) => decodeURIComponent(s.slice(1, -1))); ids = ids.filter((d) => want.includes(d)); } return j(ids.map((d) => ({ client_bill_id: d }))); }
  if (path.startsWith("/rest/v1/rpc/")) { const name = path.split("/").pop(); world.rpcCalls = [...(world.rpcCalls || []), { name, auth: opts.headers.Authorization, body: JSON.parse(opts.body || "{}") }]; const r = world.rpc[name]; return r ? j(r) : j({ message: "no function" }, 404); }
  if (path.startsWith("/storage/v1/object/sign/bill-documents/")) { const p = decodeURIComponent(path.replace("/storage/v1/object/sign/bill-documents/", "")); return world.objects.has(p) ? j({ signedURL: `/object/sign/bill-documents/${p}?token=t` }) : j({ statusCode: "404", error: "not_found" }, 400); }
  if (path === "/storage/v1/object/move") { const b = JSON.parse(opts.body); if (!world.objects.has(b.sourceKey)) return j({}, 400); world.objects.delete(b.sourceKey); world.objects.add(b.destinationKey); return j({ message: "ok" }); }
  if (path === "/storage/v1/object/bill-documents" && m === "DELETE") { world.removed = [...(world.removed || []), ...JSON.parse(opts.body).prefixes]; JSON.parse(opts.body).prefixes.forEach((p) => world.objects.delete(p)); return j([]); }
  if (path.startsWith("/storage/v1/object/bill-documents/") && m === "POST") { const p = decodeURIComponent(path.replace("/storage/v1/object/bill-documents/", "")); world.objects.add(p); world.uploaded = p; return j({ Key: p }); }
  return j({ message: `unmocked ${m} ${path}` }, 500);
};
const req = (p, { method = "GET", token = "good", body, form } = {}) => new Request(`https://cleared.ogbara.com.au${p}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: form || (body ? JSON.stringify(body) : undefined) });
let fails = 0; const ok = (cond, label, extra = "") => { if (!cond) fails++; console.log(cond ? "PASS" : "FAIL", label, extra); };
const row = (cid, extra = {}) => ({ id: crypto.randomUUID(), client_bill_id: cid, user_id: ME, household_id: HH, app_instance_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", biller: "B", amount: 1, due_date: "2026-12-01", status: "unpaid", ...extra });

// GET pagination
reset({ bills: Array.from({ length: 2345 }, (_, i) => row(`c${i}`)), deletions: ["gone1"] });
let r = await bills.onRequestGet({ request: req("/api/bills?includeDeleted=1"), env }); let b = await r.json();
ok(r.status === 200 && b.bills.length === 2345, "GET pages through 2,345 rows", `(${b.bills.length}, ${calls.filter((c) => c.url.includes("/rest/v1/bills")).length} page requests)`);
ok(b.complete === true && b.deleted?.[0] === "gone1", "GET includeDeleted returns deletion records + complete flag");
r = await bills.onRequestGet({ request: req("/api/bills"), env }); b = await r.json();
ok(!("deleted" in b) && !("complete" in b), "GET without includeDeleted keeps old shape for cached clients");
reset({ membersOk: false }); r = await bills.onRequestGet({ request: req("/api/bills?includeDeleted=1"), env });
ok(r.status === 503, "GET fails (503) when household lookup fails, instead of returning personal-only list", r.status);
reset({ membersOk: false }); r = await bills.onRequestPost({ request: req("/api/bills", { method: "POST", body: { bills: [{ clientBillId: "x" }] } }), env });
ok(r.status === 503 && !world.upserted, "POST fails (503) on household lookup error, never writes household bills as personal");

// POST blocks resurrection + purges paid docs at author path
reset({ deletions: ["dead1"], bills: [row("paid1", { user_id: PARTNER })] });
r = await bills.onRequestPost({ request: req("/api/bills", { method: "POST", body: { appInstanceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", bills: [{ clientBillId: "dead1", biller: "Z", amount: 1 }, { clientBillId: "live1", biller: "Y", amount: 0, dueDate: "2026-12-01" }, { clientBillId: "paid1", biller: "P", amount: 3, status: "paid" }] } }), env });
b = await r.json();
ok(b.deleted?.join() === "dead1" && world.upserted.length === 2 && !world.upserted.some((x) => x.client_bill_id === "dead1"), "POST refuses to re-create a deleted bill and reports it back");
ok(world.upserted.find((x) => x.client_bill_id === "live1")?.amount === 0, "POST stores a $0 bill");
ok(world.removed?.includes(`users/${PARTNER}/paid1`) && world.removed?.includes(`${HH}/paid1`), "paid bill's scan purged at partner-author fixed path + legacy path");

// DELETE via RPC
reset({ rpc: { delete_bills: [{ deleted_client_bill_id: "g2", author_id: PARTNER }] } });
r = await bills.onRequestDelete({ request: req("/api/bills", { method: "DELETE", body: { clientBillIds: ["g2", "local-only"] } }), env }); b = await r.json();
ok(r.status === 200 && world.rpcCalls[0].name === "delete_bills" && world.rpcCalls[0].auth === "Bearer good", "DELETE calls delete_bills() as the user", JSON.stringify(b));
ok(world.removed.includes(`users/${PARTNER}/g2`) && world.removed.includes(`users/${ME}/local-only`), "DELETE purges scans at fixed paths (author's, and caller's for never-synced bills)");
reset({}); r = await bills.onRequestDelete({ request: req("/api/bills", { method: "DELETE", body: { clientBillIds: ["x"] } }), env });
ok(r.status === 404, "DELETE surfaces an error if delete_bills() is missing (SQL not run)", r.status);
r = await bills.onRequestDelete({ request: req("/api/bills", { method: "DELETE", body: { clientBillIds: Array.from({ length: 501 }, (_, i) => `x${i}`) } }), env });
ok(r.status === 400, "DELETE rejects more than 500 ids");

// Documents
reset({ bills: [row("doc1", { user_id: PARTNER })] });
const form = (cid) => { const f = new FormData(); f.append("file", new File([new Uint8Array(10)], "b.pdf", { type: "application/pdf" })); f.append("clientBillId", cid); return f; };
await docs.onRequestPost({ request: req("/api/documents", { method: "POST", form: form("doc1") }), env });
ok(world.uploaded === `users/${PARTNER}/doc1`, "upload for partner's bill goes under the bill author's fixed path", world.uploaded);
await docs.onRequestPost({ request: req("/api/documents", { method: "POST", form: form("newbill") }), env });
ok(world.uploaded === `users/${ME}/newbill`, "upload for a not-yet-synced bill goes under the caller's path", world.uploaded);
// legacy object stranded under old household prefix of the bill author (bill now personal)
reset({ household: null, bills: [row("old1", { household_id: HH })], objects: new Set([`${HH}/old1`]) });
r = await docs.onRequestGet({ request: req("/api/documents?clientBillId=old1"), env }); b = await r.json();
ok(r.status === 200 && b.url.includes(`users/${ME}/old1`) && world.objects.has(`users/${ME}/old1`) && !world.objects.has(`${HH}/old1`), "legacy scan found, moved to fixed path, and signed");
reset({ household: HH, bills: [row("p1", { user_id: PARTNER })], objects: new Set([`users/${PARTNER}/p1`]) });
r = await docs.onRequestGet({ request: req("/api/documents?clientBillId=p1"), env });
ok(r.status === 200, "household member can view partner-authored scan at fixed path");
reset({ household: null, bills: [], objects: new Set([`users/${PARTNER}/p1`]) });
r = await docs.onRequestGet({ request: req("/api/documents?clientBillId=p1"), env });
ok(r.status === 404, "no visible bill -> can't reach someone else's scan", r.status);
reset({ bills: [row("d1")], objects: new Set([`users/${ME}/d1`, `${HH}/d1`]) });
await docs.onRequestDelete({ request: req("/api/documents", { method: "DELETE", body: { clientBillId: "d1" } }), env });
ok(world.objects.size === 0, "document delete removes fixed + legacy copies");
r = await docs.onRequestGet({ request: req("/api/documents?clientBillId=d1", { token: "" }), env });
ok(r.status === 401, "documents still require sign-in");

// Household
reset({ rpc: { leave_household: { ok: true, left_household_id: HH } } });
r = await household.onRequestDelete({ request: req("/api/household", { method: "DELETE", body: {} }), env });
ok(r.status === 200 && world.rpcCalls[0].auth === "Bearer good" && !calls.some((c) => c.m === "PATCH" || (c.m === "DELETE" && c.url.includes("/rest/v1/"))), "leave = one leave_household() call as the user, no separate writes");
reset({}); r = await household.onRequestDelete({ request: req("/api/household", { method: "DELETE", body: {} }), env });
ok(r.status === 502, "leave reports failure if the function is missing", r.status);
for (const [code, status] of [["invalid", 400], ["wrong_email", 403], ["already_member", 400]]) {
  reset({ rpc: { accept_household_invite: { error: code } } });
  r = await accept.onRequestPost({ request: req("/api/household/accept", { method: "POST", body: { token: "t" } }), env }); b = await r.json();
  ok(r.status === status, `accept maps ${code} -> ${status}`, b.error);
}
reset({ rpc: { accept_household_invite: { ok: true, household_id: HH } } });
r = await accept.onRequestPost({ request: req("/api/household/accept", { method: "POST", body: { token: "t" } }), env }); b = await r.json();
ok(r.status === 200 && b.household?.id === HH && world.rpcCalls[0].body.p_token === "t", "accept succeeds and returns the household");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exitCode = fails ? 1 : 0;
