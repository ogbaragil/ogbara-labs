import { device, db, USERS } from "./harness.mjs";
let fails = 0; const ok = (c, label, extra = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", label, extra); };
const GIL = USERS["tok-gil"].id, AMANDA = USERS["tok-amanda"].id, HH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

console.log("--- 1. Deletes reach Gil's other device");
const phone = await device("phone", "tok-gil"), laptop = await device("laptop", "tok-gil");
await phone.addBill({ biller: "Superloop", amount: 95 });
await phone.addBill({ biller: "AGL", amount: 210 });
await laptop.sync();
ok(laptop.billers() === "AGL,Superloop", "laptop has both bills", laptop.billers());
phone.run(`deleteBill(state.bills.find((b) => b.biller === "Superloop").id)`); await phone.sync();
await laptop.sync();
ok(laptop.billers() === "AGL", "Superloop deleted on phone is gone from laptop", laptop.billers());

console.log("--- 2. A stale device can't bring a deleted bill back");
await phone.addBill({ biller: "Origin", amount: 120 });
await laptop.sync();
laptop.w.online = false;
laptop.run(`(() => { const b = state.bills.find((x) => x.biller === "Origin"); b.amount = 999; markBillDirty(b); })()`);
phone.run(`deleteBill(state.bills.find((b) => b.biller === "Origin").id)`); await phone.sync();
laptop.w.online = true; await laptop.sync();
ok(!db.bills.some((b) => b.biller === "Origin"), "server did not re-create Origin from the laptop's offline edit");
ok(!laptop.billers().includes("Origin") && laptop.run("state.dirtyBills.length") === 0, "laptop dropped Origin and its pending edit", laptop.billers());
await phone.sync(); ok(!phone.billers().includes("Origin"), "phone still without Origin");

console.log("--- 3. Household: partner's delete reaches Gil; leaving removes partner's bills");
db.members.push({ household_id: HH, user_id: GIL }, { household_id: HH, user_id: AMANDA });
db.bills.forEach((b) => { b.household_id = HH; });
const amanda = await device("amanda", "tok-amanda");
await amanda.addBill({ biller: "Netflix", amount: 22 });
await phone.sync(); await laptop.sync();
ok(phone.billers() === "AGL,Netflix", "Gil sees Amanda's Netflix", phone.billers());
amanda.run(`deleteBill(state.bills.find((b) => b.biller === "AGL").id)`); await amanda.sync();
await phone.sync(); await laptop.sync();
ok(phone.billers() === "Netflix" && laptop.billers() === "Netflix", "AGL deleted by Amanda is gone from both of Gil's devices", `${phone.billers()} / ${laptop.billers()}`);
await phone.addBill({ biller: "Telstra", amount: 80 });
await amanda.sync();
// Amanda leaves: her bills revert to personal (what leave_household() does)
db.members = db.members.filter((m) => m.user_id !== AMANDA);
db.bills.forEach((b) => { if (b.user_id === AMANDA) b.household_id = null; });
await amanda.sync(); await phone.sync();
ok(amanda.billers() === "Netflix", "after leaving, Amanda's device no longer holds Gil's bills", amanda.billers());
ok(phone.billers() === "Telstra", "Gil's device no longer holds Amanda's Netflix", phone.billers());

console.log("--- 4. Delete all occurrences only touches the same series");
await phone.addBill({ biller: "Telstra", amount: 45, recurrence: "monthly" }); // a second, separate Telstra account
const [t1, t2] = phone.run(`state.bills.filter((b) => b.biller === "Telstra").map((b) => b.id)`);
phone.run(`deleteOccurrences(${JSON.stringify(t2)})`); await phone.sync();
ok(phone.run(`state.bills.filter((b) => b.biller === "Telstra").length`) === 1 && phone.run(`state.bills.some((b) => b.id === ${JSON.stringify(t1)})`), "the other Telstra bill survives", phone.billers());
// a real series: monthly bill paid twice -> history rows share seriesId
await phone.addBill({ biller: "Gym", amount: 30, recurrence: "monthly", category: "other" });
for (let i = 0; i < 2; i++) phone.run(`(() => { const b = state.bills.find((x) => x.biller === "Gym" && x.status === "unpaid"); applyPaid(b, "2026-12-01", ""); render(); })()`);
const gymCount = phone.run(`state.bills.filter((b) => b.biller === "Gym").length`);
const gymUnpaid = phone.run(`state.bills.find((b) => b.biller === "Gym" && b.status === "unpaid")`);
phone.run(`openDeleteModal(state.bills.find((b) => b.id === ${JSON.stringify(gymUnpaid.id)}))`);
const modalText = phone.w.document.querySelector("#deleteModalText").textContent, btnText = phone.w.document.querySelector("#deleteSeriesButton").textContent;
ok(btnText === "Stop this bill (keeps 2 paid records)" && /2 paid records stay in your history/.test(modalText), "dialog offers 'Stop this bill (keeps 2 paid records)'", `"${btnText}"`);
phone.run("closeDeleteModal()");
phone.run(`deleteOccurrences(${JSON.stringify(gymUnpaid.id)})`); await phone.sync();
ok(phone.run(`state.bills.filter((b) => b.biller === "Gym").every((b) => b.status === "paid")`) && phone.run(`state.bills.filter((b) => b.biller === "Gym").length`) === 2, "stopping the Gym bill keeps its 2 paid records, removes the upcoming one", phone.billers());
ok(db.bills.filter((b) => b.biller === "Gym").length === 2 && db.bills.filter((b) => b.biller === "Gym").every((b) => b.status === "paid"), "server matches: 2 paid Gym records, no unpaid");
ok(phone.billers().includes("Telstra"), "Telstra untouched");
const paidGym = phone.run(`state.bills.find((b) => b.biller === "Gym")`);
phone.run(`openDeleteModal(state.bills.find((b) => b.id === ${JSON.stringify(paidGym.id)}))`);
ok(phone.w.document.querySelector("#deleteSeriesButton").hidden && phone.w.document.querySelector("#deleteOneButton").textContent === "Delete this record", "a paid record offers only 'Delete this record'");
phone.run("closeDeleteModal()");
phone.run(`deleteBill(${JSON.stringify(paidGym.id)})`); await phone.sync();
ok(phone.run(`state.bills.filter((b) => b.biller === "Gym").length`) === 1, "deleting one paid record removes just that record");

console.log("--- 5. Sign-out clears the device");
phone.w.online = false;
phone.run(`(() => { const b = state.bills[0]; b.notes = "offline edit"; markBillDirty(b); })()`);
phone.w.confirmAnswer = false;
await phone.run("signOut()");
ok(phone.w.confirmed.length === 1 && phone.run("state.bills.length") > 0 && phone.run("hasActiveSession()"), "with an unsynced change, sign-out asks first and Cancel keeps everything", phone.w.confirmed[0]);
phone.w.online = true;
phone.w.confirmed = [];
await phone.run("signOut()");
ok(phone.w.confirmed.length === 0, "once online, sign-out syncs first and doesn't need to ask");
ok(db.bills.some((b) => b.notes === "offline edit"), "the offline edit reached the server before sign-out");
const leftovers = Object.keys(phone.w.localStorage).filter((k) => k.startsWith("cleared:") && !["cleared:dirty", "cleared:delqueue", "cleared:tombstones", "cleared:settings"].includes(k));
ok(phone.run("state.bills.length") === 0 && JSON.parse(phone.w.localStorage.getItem("cleared:bills")).length === 0 && !phone.w.localStorage.getItem("cleared:auth"), "no bills or session left on the device", JSON.stringify(leftovers));
ok(!phone.w.localStorage.getItem("cleared:owner") && !JSON.parse(phone.w.localStorage.getItem("cleared:settings")).firstName, "owner marker and settings reset");

console.log("--- 6. Expired session, then someone else signs in on the same device");
const shared = await device("shared", "tok-gil");
await shared.sync();
const gilCount = shared.run("state.bills.length");
shared.w.online = false;
shared.run(`(() => { const b = state.bills[0]; b.notes = "gil private note"; markBillDirty(b); })()`);
shared.w.online = true;
shared.run(`state.auth.expiresAt = Date.now() - 1000; saveAuth()`);
await shared.run("ensureFreshSession()"); // refresh fails -> logout(), data kept
ok(!shared.run("hasActiveSession()") && shared.run("state.bills.length") === gilCount, "expired session signs out but keeps Gil's data (same person may sign back in)");
shared.w.document.querySelector("#authEmail").value = "amanda@x.com";
shared.w.document.querySelector("#authPassword").value = "pw12345678";
await shared.run('authenticate("login")');
await shared.settle(); await shared.sync();
ok(!shared.billers().includes("Telstra") && shared.run("state.bills.every((b) => b.biller === 'Netflix')"), "Amanda sees only her own bills", shared.billers());
ok(!db.bills.some((b) => b.notes === "gil private note" && b.user_id === AMANDA), "Gil's unsynced edit was not pushed into Amanda's account");

console.log("--- 7. $0 bill");
await amanda.addBill({ biller: "Credit covered", amount: 0 });
ok(amanda.billers().includes("Credit covered") && db.bills.some((b) => b.biller === "Credit covered" && b.amount === 0), "$0 bill saved and synced");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
