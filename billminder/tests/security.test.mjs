// Security guarantees from Phase 0 onwards: every endpoint that touches data,
// money (OpenAI) or email needs a signed-in user; scans are capped and size-
// limited; manual reminder runs are off without their secret.
import { fileURLToPath } from "node:url";
const root = process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url));
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };
const env = { VITE_SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc", OPENAI_API_KEY: "sk", VITE_SUPABASE_URL: "https://x.supabase.co" };
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let scans = 0, usageOk = true, openaiCalls = 0;
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  if (u.pathname === "/auth/v1/user") return opts.headers?.Authorization === "Bearer good" ? j({ id: ME, email: "me@x.com" }) : j({}, 401);
  if (u.pathname === "/rest/v1/rpc/increment_extraction_usage") { if (!usageOk) return j({}, 404); scans += 1; return j(scans <= 50 ? scans : 0); }
  if (u.hostname === "api.openai.com") { openaiCalls += 1; return j({ output_text: JSON.stringify({ biller: "X", amount_due: 1, due_date: "2026-12-01", invoice_number: "", reference: "", category: "other", notes: "", payment_method: "unknown", biller_code: "", pay_url: "", confidence: 0.9 }) }); }
  if (u.pathname.startsWith("/rest/v1/")) return j([]);
  return j({}, 500);
};
const call = async (file, method, path, { token, body, form } = {}) => {
  const mod = await import(`${root}/functions/api/${file}`);
  const handler = mod[{ GET: "onRequestGet", POST: "onRequestPost", DELETE: "onRequestDelete" }[method]];
  return handler({ request: new Request(`https://cleared.ogbara.com.au${path}`, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: form || (body ? JSON.stringify(body) : undefined) }), env });
};
const pdf = (size = 1000) => { const f = new FormData(); f.append("file", new File([new Uint8Array(size)], "bill.pdf", { type: "application/pdf" })); f.append("pdf", new File([new Uint8Array(size)], "bill.pdf", { type: "application/pdf" })); f.append("clientBillId", "abc"); return f; };

for (const [file, method, path, body] of [
  ["bills.js", "GET", "/api/bills"], ["bills.js", "POST", "/api/bills", { bills: [] }], ["bills.js", "DELETE", "/api/bills", { clientBillIds: ["x"] }],
  ["documents.js", "GET", "/api/documents?clientBillId=abc"], ["extract-bill.js", "POST", "/api/extract-bill"],
  ["push.js", "GET", "/api/push"], ["push.js", "POST", "/api/push", {}], ["client-errors.js", "POST", "/api/client-errors", { message: "x" }],
  ["household/invite.js", "POST", "/api/household/invite", { email: "a@b.com" }], ["settings.js", "POST", "/api/settings", {}]
]) {
  const r = await call(file, method, path, { body, form: file === "extract-bill.js" ? pdf() : undefined });
  ok(r.status === 401, `${method} ${path} without sign-in is refused`, r.status);
}
let r = await call("extract-bill.js", "POST", "/api/extract-bill", { token: "good", form: pdf(11 * 1024 * 1024) });
ok(r.status === 400, "scan over 10 MB is refused");
for (let i = 0; i < 50; i += 1) await call("extract-bill.js", "POST", "/api/extract-bill", { token: "good", form: pdf() });
r = await call("extract-bill.js", "POST", "/api/extract-bill", { token: "good", form: pdf() });
ok(r.status === 429 && openaiCalls === 50, "51st scan in a day is refused before reaching OpenAI", `${r.status}, ${openaiCalls} OpenAI calls`);
usageOk = false;
r = await call("extract-bill.js", "POST", "/api/extract-bill", { token: "good", form: pdf() });
ok(r.status === 503 && openaiCalls === 50, "if usage can't be counted, scanning fails closed");
const worker = (await import(`${root}/worker/reminder-worker.js`)).default;
r = await worker.fetch(new Request("https://w/run-reminders", { method: "POST" }), {});
ok(r.status === 503, "manual reminder runs are off without REMINDER_CRON_SECRET");
let exists = true; try { await import(`${root}/functions/api/send-email.js`); } catch { exists = false; }
ok(!exists, "the old open email endpoint is gone");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
