import { device, db, USERS } from "./harness.mjs";
let fails = 0; const ok = (c, label, extra = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", label, extra); };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return iso(d); };
const g = await device("gil", "tok-gil");
const $ = (sel) => g.w.document.querySelector(sel);
Object.defineProperty(g.w.navigator, "clipboard", { value: { writeText: async (t) => { g.w.copied = t; } } });
async function addFull(f) {
  g.run("openBillSheet()");
  $("#billerInput").value = f.biller; $("#amountInput").value = String(f.amount); $("#dueDateInput").value = f.dueDate;
  $("#recurrenceInput").value = f.recurrence || "once"; $("#categoryInput").value = f.category || "telecom";
  $("#paymentMethodInput").value = f.method || "unknown"; $("#billerCodeInput").value = f.billerCode || "";
  $("#debitLabelInput").value = f.label || ""; $("#payUrlInput").value = f.payUrl || ""; $("#referenceInput").value = f.reference || "";
  $("#notesInput").value = f.notes || ""; $("#amountDueNowInput").value = f.dueNow ?? "";
  await g.run("saveBillFromForm({ preventDefault() {} })"); await g.sync();
}
const find = (biller, extra = "") => g.run(`state.bills.find((b) => b.biller === ${JSON.stringify(biller)}${extra})`);

console.log("--- Superloop: $95 bill, $5.10 actually owing, PayTo");
await addFull({ biller: "Superloop", amount: 95, dueDate: day(5), recurrence: "monthly", method: "payto", label: "CBA 062-000 12345678" });
let sl = find("Superloop");
ok(sl.debitAccountLabel === "CBA ••5678", "full account number masked to last 4 digits", sl.debitAccountLabel);
const srv = db.bills.find((b) => b.biller === "Superloop");
ok(srv.payment_method === "payto" && srv.debit_account_label === "CBA ••5678", "server stores method + masked label", `${srv.payment_method} / ${srv.debit_account_label}`);
g.run(`openDetailSheet(${JSON.stringify(sl.id)})`);
$("#dtDueNowInput").value = "5.10";
$("#dtDueNowForm").dispatchEvent(new g.w.Event("submit", { cancelable: true })); await g.sync();
sl = find("Superloop");
ok(sl.amountDueNow === 5.1 && db.bills.find((b) => b.biller === "Superloop").amount_due_now === 5.1, "amount due now saved and synced ($5.10)");
ok(/5\.10/.test($(".dt-amount").textContent) && /bill was A\$95/.test($(".dt-sub").textContent), "detail shows $5.10 due now, bill was $95", `${$(".dt-amount").textContent} | ${$(".dt-sub").textContent}`);
g.run("showView('overview')");
const upcoming = $("#ovUpcoming").textContent;
ok(!/Superloop/.test(upcoming.split("Debits automatically")[0]) && /Debits automatically[\s\S]*Superloop/.test(upcoming), "Superloop is under 'Debits automatically', not 'You need to pay'");
ok(/\+A\$5 auto/.test($("#ovStats").textContent), "Due this week tile: Superloop counted as +$5 auto, not as a bill to pay", $("#ovStats [data-focus='week'] .tile-n").textContent);

console.log("--- Debit day: 'Did $5.10 come out?'");
g.run(`(() => { const b = state.bills.find((x) => x.biller === "Superloop"); b.dueDate = ${JSON.stringify(day(0))}; markBillDirty(b); render(); })()`);
ok(g.run(`billStatus(state.bills.find((b) => b.biller === "Superloop"))`) === "awaiting", "on its debit date the bill is 'awaiting confirmation', not due/overdue");
ok(/DID IT COME OUT\?/.test($("#ovHero").textContent) && /\$5\.10/.test($("#ovHero").textContent), "hero card asks 'Did it come out?' with $5.10");
$("#ovHero [data-confirm-debit]").click(); await g.sync();
const paidSl = find("Superloop", " && b.status === 'paid'"), nextSl = find("Superloop", " && b.status === 'unpaid'");
ok(paidSl?.amountPaid === 5.1 && paidSl.paidAt === day(0), "Yes: marked paid on the debit date with $5.10 recorded", `${paidSl?.amountPaid} on ${paidSl?.paidAt}`);
ok(nextSl && nextSl.paymentMethod === "payto" && nextSl.debitAccountLabel === "CBA ••5678" && nextSl.amountDueNow === null && nextSl.amount === 95, "next month's Superloop carries PayTo + account, amount due now reset, statement $95");
ok(db.bills.find((b) => b.biller === "Superloop" && b.status === "paid")?.amount_paid === 5.1, "server has amount_paid 5.10 on the paid record");

console.log("--- A debit that didn't come out");
await addFull({ biller: "Origin", amount: 210, dueDate: day(0), method: "direct_debit", category: "utilities" });
g.run("render()");
$("#ovHero [data-missed-debit]") ? $("#ovHero [data-missed-debit]").click() : null; await g.sync();
const org = find("Origin");
ok(org.debitMissed === true && g.run(`needsAction(state.bills.find((b) => b.biller === "Origin"))`), "No: flagged as missed and now a bill to pay");
g.run("showView('overview')");
ok(/You need to pay[\s\S]*Origin/.test($("#ovUpcoming").textContent.split("Debits automatically")[0]), "Origin now listed under 'You need to pay'");

console.log("--- BPAY details, pay link and copy");
await addFull({ biller: "Yarra Valley Water", amount: 180.4, dueDate: day(12), method: "bpay", billerCode: "12 34 56", reference: "998877665", payUrl: "https://www.yvw.com.au/pay", category: "utilities_water" });
const yvw = find("Yarra Valley Water");
ok(yvw.billerCode === "123456", "biller code stored as digits", yvw.billerCode);
g.run(`openDetailSheet(${JSON.stringify(yvw.id)})`);
const copyBtns = g.w.document.querySelectorAll("#detailBody [data-copy]");
ok(copyBtns.length === 2, "detail shows biller code + reference with Copy buttons");
copyBtns[1].click(); await new Promise((r) => setTimeout(r, 20));
ok(g.w.copied === "998877665", "Copy puts the CRN on the clipboard", g.w.copied);
const link = $("#detailBody .pay-link");
ok(link && link.getAttribute("href") === "https://www.yvw.com.au/pay" && link.rel.includes("noopener") && /www\.yvw\.com\.au/.test(link.textContent), "pay link opens the biller's page (hostname shown, noopener)");
g.run("closeDetailSheet()");

console.log("--- Unsafe links are refused");
await addFull({ biller: "Sketchy", amount: 10, dueDate: day(3), payUrl: "http://pay-here.example" });
ok(!find("Sketchy") && /https:\/\//.test($("#extractStatus").textContent), "http:// link blocks saving with a clear message");
g.run("closeBillSheet()");
await addFull({ biller: "Quotes", amount: 10, dueDate: day(3), payUrl: 'https://x.com/"><img src=x onerror=alert(1)>' });
g.run(`openDetailSheet(${JSON.stringify(find("Quotes").id)})`);
ok(!$("#detailBody img"), "a pay link with markup in it is encoded, not injected");
g.run("closeDetailSheet()");

console.log("--- Suggestions from notes (nothing set silently)");
await addFull({ biller: "Optus", amount: 75, dueDate: day(9), notes: "Direct debit on 9 Dec" });
ok(find("Optus").paymentMethod === "unknown", "method stays Unknown until confirmed");
g.run("showView('overview')");
ok(/doesn't say how|don't say how/.test($("#ovUpcoming").textContent), "Overview shows the 'review how bills are paid' banner");
g.run(`openDetailSheet(${JSON.stringify(find("Optus").id)})`);
ok(/Direct debit/.test($("#detailBody .suggest-box").textContent), "detail suggests Direct debit from the notes");
$("#dtAcceptMethod").click(); await g.sync();
ok(find("Optus").paymentMethod === "direct_debit" && db.bills.find((b) => b.biller === "Optus").payment_method === "direct_debit", "confirming sets and syncs it");
g.run("closeDetailSheet()");

console.log("--- Mark paid records the amount actually paid");
g.run(`openPaidModal(state.bills.find((b) => b.biller === "Yarra Valley Water"))`);
ok($("#amountPaidInput").value === "180.4", "Amount paid defaults to the amount due", $("#amountPaidInput").value);
$("#amountPaidInput").value = "150"; g.run("savePaidBill()"); await g.sync();
ok(find("Yarra Valley Water").amountPaid === 150 && g.run("paidThisMonth().some((b) => b.biller === 'Yarra Valley Water')") , "paid $150 recorded");

console.log("--- Forecast uses the average of the last 3 cycles");
const sid = "series-energy";
g.run(`(() => { [[-90, 100], [-60, 200], [-30, 300]].forEach(([d, a], i) => { const due = addDays(startOfDay(new Date()), d); state.bills.push(normalizeBill({ biller: "Energy", amount: a, dueDate: formatDatePartsFromDate(due), category: "utilities_gas", recurrence: i === 2 ? "monthly" : "once", status: i === 2 ? "unpaid" : "paid", paidAt: formatDatePartsFromDate(due), seriesId: "${sid}" })); }); })()`);
const fm = g.run(`forecastMonths(6).map((m) => Math.round(m.byCategory.utilities_gas || 0))`);
ok(fm.slice(1).every((v) => v === 200), "later months forecast at $200 (avg of 100/200/300), not the latest $300", JSON.stringify(fm));

console.log("--- Paid by only in a household");
g.run("openBillSheet()"); ok($("#paidByInput").closest("label").hidden, "hidden without a household"); g.run("closeBillSheet()");
g.run(`state.household = { id: "h", members: [{ userId: ${JSON.stringify(USERS["tok-gil"].id)}, email: "gil@x.com" }, { userId: ${JSON.stringify(USERS["tok-amanda"].id)}, email: "amanda@x.com" }] }`);
g.run("openBillSheet()");
const opts = [...$("#paidByInput").options].map((o) => o.textContent);
ok(!$("#paidByInput").closest("label").hidden && opts.join(",").includes("amanda") && opts.includes("Either"), "household shows Not set / You / amanda / Either", opts.join(", "));
g.run("closeBillSheet()");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
