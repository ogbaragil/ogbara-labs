import { fileURLToPath } from "node:url";
const worker = (await import((process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "") + "/worker/reminder-worker.js")).default;
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; process.stdout.write(`${c ? "PASS" : "FAIL"} ${l} ${x}\n`); };
const GIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", AM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", HH = "hhhhhhhh-hhhh-4hhh-8hhh-hhhhhhhhhhhh";
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const D0 = "2026-12-02"; // Sydney date of the first run (22:00 UTC on 1 Dec)
const runAt = (dayOffset) => Date.UTC(2026, 11, 1 + dayOffset, 22, 0, 0);
const db = {
  settings: [
    { user_id: GIL, email: "gil@example.com", first_name: "Gilbert", reminder_lead_days: 3, timezone: "Australia/Sydney", overdue_nudges: true, email_reminders: true },
    { user_id: AM, email: "amanda@example.com", first_name: "Amanda", reminder_lead_days: 1, timezone: "Australia/Sydney", overdue_nudges: false, email_reminders: true }
  ],
  members: [{ household_id: HH, user_id: GIL }, { household_id: HH, user_id: AM }],
  bills: [], log: [], logId: 1
};
const bill = (id, biller, due, extra = {}) => db.bills.push({ id, client_bill_id: `c-${id}`, biller, amount: 100, amount_due_now: null, due_date: due, status: "unpaid", payment_method: "unknown", debit_missed: false, debit_account_label: null, biller_code: null, reference: null, paid_by: null, user_id: GIL, household_id: HH, ...extra });
bill("agl", "AGL", addDays(D0, 2));
bill("optus", "Optus", addDays(D0, 5), { amount: 75 });
bill("superloop", "Superloop", addDays(D0, 1), { payment_method: "payto", amount: 95, amount_due_now: 5.1, debit_account_label: "CBA ••5678" });
bill("water", "Yarra Valley Water", D0, { payment_method: "bpay", biller_code: "123456", reference: "998877", paid_by: AM, amount: 180.4 });
bill("old", "Council rates", addDays(D0, -3), { amount: 420 });
bill("ancient", "Ancient", addDays(D0, -20));
bill("netflix", "Netflix", addDays(D0, -2), { payment_method: "card_auto", amount: 22.99 });
bill("paidtoday", "Paid already", D0, { status: "paid" });

const sent = []; let resendFailFor = null; const logs = [];
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), m = opts.method || "GET", q = u.searchParams;
  if (u.hostname === "api.resend.com") {
    const body = JSON.parse(opts.body);
    if (resendFailFor && body.to[0] === resendFailFor) return j({ name: "internal_server_error", message: `failed for ${body.to[0]}` }, 500);
    sent.push(body); return j({ id: `e${sent.length}` });
  }
  if (u.pathname === "/rest/v1/user_settings") return j(db.settings.filter((s) => s.email_reminders));
  if (u.pathname === "/rest/v1/push_subscriptions") return j([]);
  if (u.pathname === "/rest/v1/household_members") {
    const uid = q.get("user_id")?.slice(3), hid = q.get("household_id")?.slice(3);
    return j(db.members.filter((x) => (uid ? x.user_id === uid : x.household_id === hid)));
  }
  if (u.pathname === "/rest/v1/bills") {
    const [gte, lte] = q.getAll("due_date").map((v) => v.slice(4));
    const orf = q.get("or"); const uid = q.get("user_id")?.slice(3);
    return j(db.bills.filter((b) => b.status === "unpaid" && b.due_date >= gte && b.due_date <= lte &&
      (orf ? (orf.includes(b.user_id) || (b.household_id && orf.includes(b.household_id))) : b.user_id === uid)));
  }
  if (u.pathname === "/rest/v1/reminder_log" && m === "POST") {
    const created = [];
    for (const r of JSON.parse(opts.body)) {
      if (db.log.some((x) => x.bill_id === r.bill_id && x.user_id === r.user_id && x.stage === r.stage && x.due_date === r.due_date && x.channel === r.channel)) continue;
      const row = { id: db.logId++, ...r }; db.log.push(row); created.push(row);
    }
    return j(created, 201);
  }
  if (u.pathname === "/rest/v1/reminder_log" && m === "DELETE") {
    const ids = q.get("id").slice(4, -1).split(",").map(Number); db.log = db.log.filter((x) => !ids.includes(x.id)); return new Response(null, { status: 204 });
  }
  return j({ message: `unmocked ${m} ${u.pathname}` }, 500);
};
for (const k of ["log", "error"]) console[k] = (...a) => logs.push(a.map(String).join(" "));
const env = { SUPABASE_SERVICE_ROLE_KEY: "k", RESEND_API_KEY: "r", RESEND_FROM_EMAIL: "Cleared <r@ogbara.com.au>" };
async function day(offset, extraEnv = {}) {
  const waits = []; sent.length = 0;
  await worker.scheduled({ scheduledTime: runAt(offset) }, { ...env, ...extraEnv }, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return sent.slice();
}
const mail = (list, who) => list.find((e) => e.to[0] === `${who}@example.com`);
const has = (e, biller) => e && e.text.includes(`${biller} —`);

// ---- dry run first
let out = await day(0, { REMINDER_DRY_RUN: "true" });
ok(out.length === 0 && db.log.length === 0, "dry run: nothing sent, nothing recorded");
ok(logs.some((l) => /DRY RUN for .*would send "Cleared:/.test(l) && /AGL \[lead/.test(l)), "dry run logs what each digest would contain");

// ---- day 0
out = await day(0);
const g = mail(out, "gil"), a = mail(out, "amanda");
ok(out.length === 2, "one digest per person", `${out.length} emails`);
ok(has(g, "AGL") && has(g, "Superloop") && has(g, "Council rates") && has(g, "Netflix") && has(g, "Yarra Valley Water") && !has(g, "Optus") && !has(g, "Ancient") && !has(g, "Paid already"),
  "Gilbert: AGL (lead), Superloop (auto heads-up), rates (overdue), Netflix (confirm), and the water bill even though it's 'Paid by' Amanda; not Optus (outside 3 days), not 20-day-old or paid bills");
ok(has(a, "Yarra Valley Water") && has(a, "Superloop") && !has(a, "AGL") && !has(a, "Council rates"), "Amanda: her water bill + Superloop; AGL outside her 1-day lead; no overdue (nudges off)");
ok(g.subject === "Cleared: 1 bill due today, 1 overdue, 1 bill coming up, 1 debit to confirm, 1 automatic debit", "subject summarises the digest", g.subject);
ok(/Superloop — A?\$5\.10 — debits tomorrow \(from CBA ••5678\)/.test(g.text), "automatic line: amount due now, 'debits tomorrow', from account", (g.text.match(/Superloop.*/) || [])[0]);
ok(/Netflix — .* was due to come out .*tap to confirm/.test(g.text) && /DID THESE COME OUT\?/.test(g.text), "unconfirmed debit asks 'Did these come out?'");
ok(/Yarra Valley Water — .*due today \(BPAY 123456, Ref 998877\)/.test(a.text), "BPAY details in the line", (a.text.match(/Yarra.*/) || [])[0]);
ok(g.text.includes("https://cleared.ogbara.com.au/?bill=c-agl") && g.html.includes("?bill=c-agl"), "each bill links straight to it in the app");
ok(!logs.join("\n").includes("@example.com"), "no email addresses in the logs");

// ---- same morning again (e.g. a retry)
out = await day(0);
ok(out.length === 0, "running again the same day sends nothing (no duplicates)");

// ---- day 1
out = await day(1);
ok(mail(out, "gil") && has(mail(out, "gil"), "Yarra Valley Water") && !has(mail(out, "gil"), "AGL") && !has(mail(out, "gil"), "Superloop"), "day 1: Gilbert gets only the new overdue nudge for the water bill; AGL and Superloop not repeated");
ok(has(mail(out, "amanda"), "AGL") && !has(mail(out, "amanda"), "Superloop"), "day 1: Amanda gets AGL (now inside her 1-day lead), not Superloop again");

// ---- days 2 and 3 skipped (missed cron runs); day 4 catches up
out = await day(4);
const g4 = mail(out, "gil");
ok(has(g4, "Optus") && /Optus — .*due tomorrow/.test(g4.text), "missed runs: Optus is caught up on day 4 (due tomorrow)");
ok(has(g4, "AGL") && /AGL — .*2 days overdue/.test(g4.text), "AGL now overdue: +1-day nudge (caught up)");
ok(has(g4, "Superloop") && /Superloop — .*was due to come out/.test(g4.text), "Superloop unconfirmed after its date: 'Did it come out?'");
ok(has(g4, "Council rates") && /STILL OVERDUE/.test(g4.text), "rates 7 days overdue: second nudge");
ok(!has(g4, "Netflix"), "Netflix confirm not repeated");

// ---- confirm Superloop in the app (paid) -> no more mentions; a debit that failed becomes a bill to pay
db.bills.find((b) => b.id === "superloop").status = "paid";
db.bills.find((b) => b.id === "netflix").debit_missed = true;
out = await day(5);
ok(!has(mail(out, "gil"), "Superloop"), "confirmed debit drops out");
ok(has(mail(out, "gil"), "Netflix") && /OVERDUE/.test(mail(out, "gil").text), "debit marked 'didn't come out' is treated as a bill to pay (overdue nudge)");

// ---- send failure is retried next run
db.bills.find((b) => b.id === "optus").due_date = addDays(D0, 9); // rescheduled
resendFailFor = "gil@example.com";
const before = db.log.length;
out = await day(6);
ok(!mail(out, "gil") && db.log.length === before, "failed send: nothing kept in the log", `${before} -> ${db.log.length}`);
resendFailFor = null;
out = await day(6);
ok(has(mail(out, "gil"), "Optus"), "next run retries and sends it (rescheduled Optus reminded afresh)");
ok(logs.some((l) => /Error for aaaaaaaa/.test(l)) && !logs.join("\n").includes("@example.com"), "failure logged by user id, still no addresses");

// ---- each person can turn reminders off
db.settings.find((x) => x.user_id === AM).email_reminders = false;
db.bills.push({ id: "newone", client_bill_id: "c-newone", biller: "New bill", amount: 10, amount_due_now: null, due_date: addDays(D0, 7), status: "unpaid", payment_method: "unknown", debit_missed: false, paid_by: AM, user_id: AM, household_id: HH });
out = await day(7);
ok(!mail(out, "amanda") && has(mail(out, "gil"), "New bill"), "Amanda switched hers off: she gets nothing; Gilbert still gets her bill");

// ---- old bills never: 14-day cap
ok(!sent.concat().some((e) => has(e, "Ancient")), "bills more than 14 days overdue are never reminded about");
process.stdout.write(fails ? `\n${fails} FAILED\n` : "\nall passed\n");
process.exitCode = fails ? 1 : 0;
