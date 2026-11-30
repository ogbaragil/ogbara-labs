// Fix (1 Dec): opening a screen or dialog must never put the cursor in a
// field (that scrolls to it and opens the phone keyboard). Focus goes to the
// panel itself; fields get focus only when tapped. A few deliberate
// exceptions respond to a tap whose whole point is that field.
import { device } from "./harness.mjs";
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };
const tick = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const d = await device("focus");
const { w } = d; const doc = w.document;
// The test browser has no layout; give elements a box like a real phone
// would, so "is this field visible?" checks behave as they do on a device.
w.Element.prototype.getClientRects = function () { return this.closest("[hidden]") ? [] : [{ width: 100, height: 20 }]; };
const typing = () => { const a = doc.activeElement; return a && a.matches("input:not([type=checkbox]):not([type=button]), select, textarea") ? `#${a.id || a.name || a.tagName}` : ""; };

d.run(`(() => {
  state.bills = [normalizeBill({ id: "optus", clientBillId: "optus", biller: "Optus", amount: 75, amountDueNow: null, dueDate: formatDatePartsFromDate(addDays(startOfDay(new Date()), 7)), recurrence: "monthly", status: "unpaid", category: "telecom", paymentMethod: "bpay" })];
  saveBills();
})()`);

console.log("--- opening things never grabs a field");
const opener = doc.querySelector("#billsSearch"); // stand-in for the row tapped
doc.body.focus();
d.run(`openDetailSheet("optus")`); await tick();
ok(doc.querySelector("#dtDueNowInput"), "the bill sheet shows the Amount due now field");
ok(typing() === "", "opening a bill does NOT focus Amount due now (no keyboard, no jump)", typing());
const detailPanel = doc.querySelector("#detailSheet .sheet-panel, #detailSheet .modal-card") || doc.querySelector("#detailSheet");
ok(detailPanel.contains(doc.activeElement) && doc.activeElement.getAttribute("role") === "dialog", "focus sits on the sheet itself, so screen readers still land inside");
const dueNow = doc.querySelector("#dtDueNowInput");
dueNow.focus(); dueNow.value = "5.10";
ok(typing() === "#dtDueNowInput", "tapping the field still puts the cursor there");
doc.querySelector("#dtDueNowForm").dispatchEvent(new w.Event("submit", { cancelable: true })); await tick();
ok(d.run(`state.bills.find((b) => b.id === "optus").amountDueNow`) === 5.1, "and it saves exactly as before ($5.10)");
d.run("closeDetailSheet()"); await tick();

const sheets = [
  ["add a bill", "openBillSheet()", "#billSheet"],
  ["edit a bill", `openBillSheet("optus")`, "#billSheet"],
  ["first-name prompt (opens by itself)", "openNameModal()", "#nameModal"],
];
for (const [label, call, sel] of sheets) {
  doc.body.focus();
  d.run(call); await tick();
  ok(doc.querySelector(sel) && typing() === "", `${label}: no field focused`, typing());
}
d.run("closeNameModal?.()"); d.run("closeBillSheet?.()"); await tick();

// The password-reset dialog opened from the email link
doc.body.focus();
d.run(`(() => { history.replaceState({}, "", "/#access_token=abc&type=recovery"); handleRecoveryRedirect(); })()`); await tick();
ok(!doc.querySelector("#resetPasswordModal").hidden && typing() === "", "password reset from the email link: no field focused", typing());
doc.querySelector("#resetPasswordModal").hidden = true; await tick();

// Every sheet and modal in the app, opened the generic way
const all = [...doc.querySelectorAll(".sheet, .modal-backdrop")].filter((e) => !e.classList.contains("ui-dialog"));
const grabbed = [];
for (const root of all) {
  doc.body.focus();
  if (root.classList.contains("sheet")) root.classList.add("open"); else root.hidden = false;
  await tick();
  if (typing()) grabbed.push(`${root.id}→${typing()}`);
  if (root.classList.contains("sheet")) root.classList.remove("open"); else root.hidden = true;
  await tick(20);
}
ok(all.length >= 5 && grabbed.length === 0, `none of the ${all.length} sheets/modals grabs a field when opened`, grabbed.join(", "));

console.log("--- search");
d.run(`showView("bills")`);
const search = doc.querySelector("#billsSearch");
search.focus(); search.value = "zzz"; search.dispatchEvent(new w.Event("input")); await tick(20);
search.blur();
doc.querySelector("#filtersClear").click(); await tick(20);
ok(search.value === "" && typing() === "", "Clear empties the search without reopening the keyboard", typing());

console.log("--- deliberate focus kept");
doc.body.focus();
d.run(`openDetailSheet("optus")`); await tick();
doc.querySelector("#dtChooseMethod")?.click(); await tick();
ok(!doc.querySelector("#dtChooseMethod") || typing() === "#paymentMethodInput", "tapping 'Choose how you pay' takes you to that one field (a picker, no keyboard)", typing());
d.run("closeBillSheet?.()"); await tick();
w.autoAnswerDialogs = false;
const p = d.run(`uiPrompt("Category name", { title: "New category" })`); await tick();
ok(typing() === "INPUT" || /ui-dialog-input/.test(doc.activeElement.className), "tapping 'New category' puts the cursor in the name box: typing a name is the only thing to do");
doc.querySelector('.ui-dialog [data-ui="cancel"]').click(); await p;

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
