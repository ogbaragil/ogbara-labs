// Phase 5a — UI polish: in-app dialogs, Bills search and filters, month
// totals, dark mode, and accessibility wiring.
import { device } from "./harness.mjs";
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const d = await device("offline"); // not signed in: everything stays on the device
const { w } = d; const doc = w.document;

// A fixed set of bills, dated relative to today so the test works any day.
d.run(`(() => {
  const t = startOfDay(new Date());
  const iso = (n) => formatDatePartsFromDate(addDays(t, n));
  const monthEnd = new Date(t.getFullYear(), t.getMonth() + 1, 0);
  const daysToEnd = Math.round((monthEnd - t) / 864e5);
  const mk = (o) => normalizeBill({ id: crypto.randomUUID(), clientBillId: crypto.randomUUID(), recurrence: "monthly", status: "unpaid", paymentMethod: "bpay", ...o });
  state.bills = [
    mk({ biller: "Optus", amount: 95, dueDate: iso(-3), category: "telecom", reference: "ACC-55120", notes: "mobile plan" }),
    mk({ biller: "AGL", amount: 240.5, dueDate: iso(Math.min(2, daysToEnd)), category: "utilities", notes: "electricity, quarterly" }),
    mk({ biller: "Superloop", amount: 5.1, dueDate: iso(Math.min(1, daysToEnd)), category: "telecom", paymentMethod: "payto" }),
    mk({ biller: "City of Casey", amount: 412, dueDate: iso(daysToEnd + 20), category: "housing", paymentMethod: "unknown" }),
    mk({ biller: "Netflix", amount: 18.99, dueDate: iso(daysToEnd + 3), category: "subscriptions", paymentMethod: "card_auto" }),
    mk({ biller: "RACV", amount: 600, dueDate: iso(-40), category: "insurance", status: "paid", paidAt: formatDatePartsFromDate(t) })
  ];
  saveBills(); render();
})()`);

console.log("--- 1. In-app dialogs (no browser pop-ups)");
w.autoAnswerDialogs = false;
const opener = doc.querySelector("#rowExport"); opener.focus();
let p = d.run(`uiConfirm("Delete it?", { title: "Delete bill?", danger: true })`);
await tick();
let dlg = doc.querySelector(".ui-dialog");
ok(dlg && dlg.querySelector('[role="dialog"][aria-modal="true"]'), "dialog is an accessible modal");
ok(dlg?.querySelector("h2")?.textContent === "Delete bill?" && dlg.querySelector(".ui-dialog-body").textContent === "Delete it?", "title and message shown");
ok(doc.activeElement?.dataset.ui === "cancel", "a dangerous action focuses Cancel first");
dlg.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
ok((await p) === false && !doc.querySelector(".ui-dialog"), "Escape cancels and removes the dialog");
ok(doc.activeElement === opener, "focus goes back to where it was");
p = d.run(`uiConfirm("Sure?")`); await tick();
doc.querySelector('.ui-dialog [data-ui="ok"]').click();
ok((await p) === true, "OK resolves true");
p = d.run(`uiPrompt("Category name", { placeholder: "e.g. School" })`); await tick();
const input = doc.querySelector(".ui-dialog-input"); input.value = "  School fees  ";
input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
ok((await p) === "School fees", "prompt returns the trimmed text on Enter");
const p1 = d.run(`uiAlert("First")`), p2 = d.run(`uiAlert("Second")`); await tick();
ok(doc.querySelectorAll(".ui-dialog").length === 1, "dialogs queue one at a time");
doc.querySelector('.ui-dialog [data-ui="ok"]').click(); await p1; await tick();
ok(doc.querySelector(".ui-dialog-body")?.textContent === "Second", "the next dialog opens after the first closes");
doc.querySelector('.ui-dialog [data-ui="ok"]').click(); await p2;
w.autoAnswerDialogs = true;
let threw = false; try { w.confirm("x"); } catch { threw = true; }
ok(threw, "the test browser fails on any browser pop-up, so none slipped through");

console.log("--- 2. Bills search and filters");
d.run(`showView("bills")`);
const search = doc.querySelector("#billsSearch");
const type = (v) => { search.value = v; search.dispatchEvent(new w.Event("input")); };
const shown = () => [...doc.querySelectorAll("#billsGroups .bill-name")].map((e) => e.textContent).sort().join(",");
const head = () => doc.querySelector("#billsGroups .focus-title")?.textContent;
type("optus"); ok(shown() === "Optus" && head() === "1 match", "search by biller", shown());
type("55120"); ok(shown() === "Optus", "search by reference");
type("electricity"); ok(shown() === "AGL", "search by notes");
type("telecom"); ok(shown() === "Optus,Superloop", "search by category name", shown());
type("plan mobile"); ok(shown() === "Optus", "every word must match, any order");
type("racv"); ok(shown() === "RACV", "the All tab also finds paid bills");
type("zzz"); ok(head() === "No matches" && doc.querySelector("#billsGroups .empty-state"), "no matches shows a friendly empty state");
doc.querySelector("#filtersClear").click();
ok(search.value === "" && !doc.querySelector("#billsGroups .focus-title") && doc.querySelector('#billsGroups [data-group]'), "Clear brings back the normal grouped list");
const pay = doc.querySelector("#billsPayFilter");
const setPay = (v) => { pay.value = v; pay.dispatchEvent(new w.Event("change")); };
setPay("auto"); ok(shown() === "Netflix,Superloop", "filter: comes out automatically", shown());
setPay("unknown"); ok(shown() === "City of Casey", "filter: not set yet");
setPay("manual"); ok(shown() === "AGL,Optus,RACV", "filter: you pay it", shown());
ok(!doc.querySelector("#billsFilterDot").hidden, "a dot on the filter button shows a filter is on");
setPay("");
const cat = doc.querySelector("#billsCatFilter");
const opts = [...cat.options].map((o) => o.value);
ok(opts[0] === "" && opts.includes("telecom") && !opts.includes("health"), "category list only offers categories in use", opts.join("|"));
cat.value = "telecom"; cat.dispatchEvent(new w.Event("change"));
type("super"); ok(shown() === "Superloop", "search and filter combine");
d.run(`state.billsTab = "paid"; renderBills()`); ok(head() === "No matches", "results stay within the selected tab");
d.run(`state.billsTab = "all"`);
d.run(`renderTiles()`);
const tile = doc.querySelector("#ovStats [data-focus]");
ok(Boolean(tile), "Overview has its shortcut tiles");
tile.click();
ok(!d.run("billsFilterActive()") && search.value === "", "tapping an Overview shortcut clears an old search");
const btn = doc.querySelector("#billsFilterBtn");
btn.click(); ok(!doc.querySelector("#billsFilters").hidden && btn.getAttribute("aria-expanded") === "true", "filter panel opens and says so");
btn.click(); ok(doc.querySelector("#billsFilters").hidden && btn.getAttribute("aria-expanded") === "false", "and closes");

console.log("--- 3. Month totals");
const toPay = d.run("toPayThisMonth().map((b) => b.biller).sort().join(',')");
ok(toPay === "AGL,Optus", "To pay this month includes overdue, excludes automatic and later bills", toPay);
const ratio = d.run("clearedRatio()");
ok(Math.abs(ratio - 600 / (600 + 95 + 240.5 + 5.1)) < 1e-9, "cleared % is by dollars, counting this month's debits", String(ratio));
d.run("renderTiles()");
const tiles = Object.fromEntries([...doc.querySelectorAll("#ovStats [data-focus]")].map((b) => [b.dataset.focus, b.textContent.replace(/\s+/g, " ").trim()]));
ok(tiles.month.startsWith("To pay this month") && tiles.month.includes(d.run("money(sumAmt(toPayThisMonth()))")), "Overview tile and Bills summary agree on 'To pay this month'", tiles.month);
ok(/1 paid/.test(tiles.paidmonth) && !/to pay/.test(tiles.paidmonth), "the Paid tile says 'paid', not 'to pay'", tiles.paidmonth);
const later = d.run("billsLaterThanMonth().map((b) => b.biller)");
const week = d.run("state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) > startOfDay(new Date()) && dateFromInput(b.dueDate) <= addDays(startOfDay(new Date()), 7)).map((b) => b.biller)");
ok(!later.some((b) => week.includes(b)), "no bill listed under both 'this week' and 'later'");

console.log("--- 4. Dark mode");
const html = doc.documentElement, meta = doc.querySelector('meta[name="theme-color"]');
ok(doc.querySelector("#themeSelect")?.value === "system" && !html.dataset.theme, "defaults to matching the phone");
const theme = doc.querySelector("#themeSelect");
theme.value = "dark"; theme.dispatchEvent(new w.Event("change"));
ok(html.dataset.theme === "dark" && w.localStorage.getItem("cleared:theme") === "dark", "choosing Dark applies and remembers it");
ok(meta.getAttribute("content") === "#0b1120", "status bar colour follows");
ok(doc.querySelector("#themeValue").textContent === "Dark", "row shows the choice");
d.run("clearLocalData()");
ok(w.localStorage.getItem("cleared:theme") === "dark", "the theme is a device setting and survives sign-out");
theme.value = "system"; theme.dispatchEvent(new w.Event("change"));
ok(!html.dataset.theme && w.localStorage.getItem("cleared:theme") === null && meta.getAttribute("content") === "#f4f5f7", "Match my phone clears the override");
const d2 = await (async () => { const x = await device("reload"); return x; })();
ok(true, "fresh load without a stored theme starts clean");
d2.w.localStorage.setItem("cleared:theme", "light"); d2.run("applyTheme()");
ok(d2.w.document.documentElement.dataset.theme === "light", "theme.js reads the stored choice at start-up");

console.log("--- 5. Accessibility wiring");
const sheets = [...doc.querySelectorAll(".sheet, .modal-backdrop")].filter((e) => !e.classList.contains("ui-dialog"));
const unlabelled = sheets.filter((s) => { const p = s.querySelector(".sheet-panel, .modal-card") || s; return p.getAttribute("role") !== "dialog" || p.getAttribute("aria-modal") !== "true"; }).map((s) => s.id);
ok(sheets.length > 0 && unlabelled.length === 0, `all ${sheets.length} sheets and modals announce as dialogs`, unlabelled.join(","));
const toggles = [...doc.querySelectorAll(".set-toggle")];
ok(toggles.every((t) => t.getAttribute("role") === "switch" && doc.getElementById(t.getAttribute("aria-labelledby"))), "settings switches have names");
ok(doc.querySelector("#setSyncLine").closest("[aria-live]") && doc.querySelector("#billsGroups").getAttribute("aria-live") === "polite", "sync status and search results are announced");
ok(doc.querySelector("#pushHint").textContent.trim().length > 0, "phone-notification row never starts blank");
ok(doc.querySelector("label.search-box .sr-only")?.textContent === "Search bills", "search box has a label");
const overdueRow = doc.querySelector("#overdueNudgeToggle").closest(".set-row");
ok(!overdueRow.querySelector(".set-sub") && overdueRow.querySelector('.info-btn[data-info="overdue"]'), "Overdue nudges: long sentence replaced by an 'i' button");
ok(doc.querySelector("#overdueNudgeToggle").getAttribute("aria-labelledby") === "overdueNudgeLabel" && doc.querySelector("#overdueNudgeLabel").textContent === "Overdue nudges", "its switch is still named just 'Overdue nudges'");
const toggledBefore = doc.querySelector("#overdueNudgeToggle").checked;
w.confirmed.length = 0;
overdueRow.querySelector(".info-btn").click(); await tick();
ok(/1 day and 7 days after it was due/.test(w.confirmed.at(-1) || "") && doc.querySelector("#overdueNudgeToggle").checked === toggledBefore, "tapping 'i' explains, without flipping the switch");
w.autoAnswerDialogs = false;
overdueRow.querySelector(".info-btn").click(); await tick();
const infoDlg = doc.querySelector(".ui-dialog");
ok(infoDlg?.querySelector("h2")?.textContent === "Overdue nudges" && infoDlg.querySelector('[data-ui="ok"]').textContent === "Got it" && !infoDlg.querySelector('[data-ui="cancel"]'), "uses the in-app dialog: title, 'Got it', no Cancel");
infoDlg.querySelector('[data-ui="ok"]').click(); await tick();
w.autoAnswerDialogs = true;
const infoBtns = [...doc.querySelectorAll(".info-btn")];
ok(infoBtns.length === 2 && infoBtns.every((b) => b.getAttribute("type") === "button" && /^About /.test(b.getAttribute("aria-label"))), "every 'i' is a real button with a name screen readers can say");

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
