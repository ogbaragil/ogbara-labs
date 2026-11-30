import { fileURLToPath } from "node:url";
const root = (process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "");
const bills = await import(`${root}/functions/api/bills.js`);
const worker = (await import(`${root}/worker/reminder-worker.js`)).default;
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };
const env = { VITE_SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc", VITE_SUPABASE_URL: "https://x.supabase.co" };
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let upserted; const sent = [];
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), m = opts.method || "GET";
  if (u.pathname === "/auth/v1/user") return j({ id: ME });
  if (u.pathname === "/rest/v1/household_members") return j([]);
  if (u.pathname === "/rest/v1/bill_deletions") return j([]);
  if (u.pathname === "/rest/v1/bills" && m === "GET") return j([]);
  if (u.pathname === "/rest/v1/bills" && m === "POST") { upserted = JSON.parse(opts.body); return new Response(null, { status: 201 }); }
  return j({}, 500);
};
const post = (b) => bills.onRequestPost({ request: new Request("https://c/api/bills", { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify({ appInstanceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", bills: [b] }) }), env });

await post({ clientBillId: "old", biller: "Telstra", amount: 80, dueDate: "2026-12-10" });
ok(!("payment_method" in upserted[0]) && !("debit_account_label" in upserted[0]) && !("amount_due_now" in upserted[0]), "older app version (no paymentMethod): payment columns left out, so saved details survive");
await post({ clientBillId: "new", biller: "X", amount: 1, dueDate: "2026-12-10", paymentMethod: "hack", debitAccountLabel: "4111 1111 1111 1111", payUrl: "javascript:alert(1)", billerCode: "12ab34", paidBy: "'; drop table", amountDueNow: -5, amountPaid: 9, status: "unpaid" });
const r = upserted[0];
ok(r.payment_method === "unknown" && r.debit_account_label === "••1111" && r.pay_url === null && r.biller_code === "1234" && r.paid_by === null && r.amount_due_now === null && r.amount_paid === null,
  "server cleans bad values: method, card number, javascript: link, paid_by, negative amount, amount_paid on unpaid", JSON.stringify({ m: r.payment_method, l: r.debit_account_label, u: r.pay_url, c: r.biller_code, p: r.paid_by, d: r.amount_due_now, a: r.amount_paid }));

// Reminder wording for automatic, BPAY and missed-debit bills is covered by
// worker-reminders.test.mjs (the daily digest replaced per-bill emails in Phase 3).
process.stdout.write(fails ? `\n${fails} FAILED\n` : "\nall passed\n");
process.exitCode = fails ? 1 : 0;
