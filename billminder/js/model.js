/* Cleared — Formatting, the bill model and analytics (totals, forecast, history, insights).
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ---------------- formatting ---------------- */
const moneyFmt = new Intl.NumberFormat(undefined, { style: "currency", currency: CURRENCY, minimumFractionDigits: 2 });
const money0Fmt = new Intl.NumberFormat(undefined, { style: "currency", currency: CURRENCY, maximumFractionDigits: 0 });
function money(n) { return moneyFmt.format(Number(n) || 0); }
function money0(n) { return money0Fmt.format(Number(n) || 0); }

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

function firstName() {
  const saved = String(state.settings?.firstName || "").trim();
  if (saved) return saved.split(/\s+/)[0];
  const email = state.auth?.email || "";
  const handle = email.split("@")[0] || "there";
  return handle.charAt(0).toUpperCase() + handle.slice(1).replace(/[._-].*$/, "");
}

function accountLabel() {
  if (!hasActiveSession()) return "Not signed in.";
  const name = String(state.settings?.firstName || "").trim();
  return name ? `Signed in as ${name}` : `Signed in as ${state.auth.email}`;
}

function relativeDue(bill) {
  const today = startOfDay(new Date());
  const due = dateFromInput(bill.dueDate);
  const diff = Math.round((due - today) / 86400000);
  if (bill.status === "paid") return "Paid";
  if (awaitingConfirmation(bill)) return "Awaiting confirmation";
  if (diff < 0) return `${Math.abs(diff)} day${Math.abs(diff) === 1 ? "" : "s"} overdue`;
  if (diff === 0) return "Due today";
  if (diff === 1) return "Due tomorrow";
  if (diff <= 30) return `Due in ${diff} days`;
  return `Due ${formatDisplayDate(bill.dueDate)}`;
}

/* ---------------- bill model ---------------- */
function normalizeBill(bill) {
  const clientBillId = String(bill.clientBillId || bill.id || crypto.randomUUID());
  return {
    id: bill.id || crypto.randomUUID(),
    clientBillId,
    seriesId: bill.seriesId || clientBillId,
    remoteId: bill.remoteId,
    biller: bill.biller || "Untitled bill",
    amount: Number(bill.amount) || 0,
    dueDate: bill.dueDate || formatDatePartsFromDate(new Date()),
    category: isValidCategory(bill.category) ? bill.category : "other",
    recurrence: RECURRENCE[bill.recurrence] ? bill.recurrence : "once",
    anchorDay: normalizeAnchorDay(bill.anchorDay, bill.dueDate),
    reference: bill.reference || "",
    notes: bill.notes || "",
    fileName: bill.fileName || "",
    hasDocument: Boolean(bill.hasDocument),
    status: bill.status === "paid" ? "paid" : "unpaid",
    paidAt: bill.paidAt || "",
    paymentNotes: bill.paymentNotes || "",
    rescheduleNotes: bill.rescheduleNotes || "",
    createdAt: bill.createdAt || new Date().toISOString(),
    updatedAt: bill.updatedAt || bill.createdAt || new Date().toISOString(),
    remindedFor: Array.isArray(bill.remindedFor) ? bill.remindedFor : [],
    paymentMethod: PAYMENT_METHODS[bill.paymentMethod] ? bill.paymentMethod : "unknown",
    billerCode: cleanBillerCode(bill.billerCode),
    debitAccountLabel: maskAccountLabel(bill.debitAccountLabel),
    payUrl: cleanPayUrl(bill.payUrl),
    paidBy: bill.paidBy || "",
    amountDueNow: optionalAmount(bill.amountDueNow),
    amountPaid: optionalAmount(bill.amountPaid),
    debitMissed: Boolean(bill.debitMissed)
  };
}

function billStatus(bill) {
  if (bill.status === "paid") return "paid";
  if (awaitingConfirmation(bill)) return "awaiting";
  const today = startOfDay(new Date());
  const due = dateFromInput(bill.dueDate);
  const lead = Number(state.settings.reminderLeadDays) || 0;
  if (due < today) return "overdue";
  if (due.getTime() === today.getTime()) return "due-today";
  const diff = Math.round((due - today) / 86400000);
  if (diff <= Math.max(lead, 7)) return "due-soon";
  return "upcoming";
}

const STATUS_META = {
  overdue:    { label: "Overdue",    color: "#dc2626" },
  "due-today":{ label: "Due today",  color: "#f59e0b" },
  "due-soon": { label: "Due soon",   color: "#6366f1" },
  upcoming:   { label: "Upcoming",   color: "#3b82f6" },
  paid:       { label: "Paid",       color: "#16a34a" },
  awaiting:   { label: "Awaiting confirmation", color: "#7c3aed" }
};

/* ---------------- analytics ---------------- */
function sumUnpaid() {
  return state.bills.filter(needsAction).reduce((t, b) => t + billAmount(b), 0);
}

function billsDueWithin(days) {
  const today = startOfDay(new Date());
  const limit = addDays(today, days);
  return state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) >= today && dateFromInput(b.dueDate) <= limit);
}

function overdueBills() {
  const today = startOfDay(new Date());
  return state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) < today);
}

// Automatic bills: the ones waiting for "Did it come out?", and the rest.
function awaitingBills() { return state.bills.filter(awaitingConfirmation).sort(byDue); }
function autoUpcomingBills() { return state.bills.filter((b) => autoPending(b) && !awaitingConfirmation(b)).sort(byDue); }
// Unpaid bills that need a payment method, ones with a suggestion first.
function needsMethodBills() {
  return state.bills
    .filter((b) => b.status === "unpaid" && b.paymentMethod === "unknown")
    .sort((a, b) => (suggestPaymentMethod(b) ? 1 : 0) - (suggestPaymentMethod(a) ? 1 : 0) || byDue(a, b));
}

function dueOn(bill, target) { return dateFromInput(bill.dueDate).getTime() === target.getTime(); }

function clearedRatio() {
  // Share of this month's bill dollars already paid: paid this month, against
  // paid + still to pay by month end (overdue included) + automatic debits due
  // this month. Measured in dollars, so a $5 bill doesn't count like a $1,200 one.
  const now = startOfDay(new Date());
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const paid = sumAmt(paidThisMonth());
  const toPay = sumAmt(toPayThisMonth());
  const auto = sumAmt(state.bills.filter((b) => autoPending(b) && dateFromInput(b.dueDate) <= monthEnd));
  const total = paid + toPay + auto;
  return total > 0 ? paid / total : 1;
}

// Bills the user still has to pay by the end of this month, overdue ones included.
function toPayThisMonth() {
  const t = startOfDay(new Date());
  const end = new Date(t.getFullYear(), t.getMonth() + 1, 0);
  return state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) <= end).sort(byDue);
}

function monthBucketKey(d) { return `${d.getFullYear()}-${d.getMonth()}`; }

// Per-category spend, smoothed evenly across the trailing window. Used only
// as a fallback for categories with no currently-active recurring bill (see
// forecastMonths) — for those we don't know the real future cadence, so
// spreading the historical total across every month gives the best available
// expected-value estimate without assuming it recurs monthly.
function categoryMonthlyRates(windowMonths = 6) {
  const today = startOfDay(new Date());
  const start = new Date(today.getFullYear(), today.getMonth() - (windowMonths - 1), 1);
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  const sums = {};
  state.bills.forEach((b) => {
    const d = dateFromInput(b.dueDate);
    if (d < start || d > end) return;
    sums[b.category] = (sums[b.category] || 0) + billAmount(b);
  });
  const rates = {};
  Object.keys(sums).forEach((c) => { rates[c] = sums[c] / windowMonths; });
  return rates;
}

// Predicted spend for the next `count` months, per category. Known commitments
// (recurring projections + scheduled unpaid bills, plus what's already been paid
// this month) are used where they exist. Categories with no currently-active
// recurring bill fall back to a smoothed historical average; categories that
// DO have one rely entirely on its real schedule — including the months it
// isn't due — so a quarterly bill isn't predicted as if it recurred monthly.
function forecastMonths(count = 6) {
  const today = startOfDay(new Date());
  const rates = categoryMonthlyRates(6);
  const out = [];
  for (let i = 0; i < count; i++) {
    const ref = new Date(today.getFullYear(), today.getMonth() + i, 1);
    out.push({ key: monthBucketKey(ref), date: ref, total: 0, byCategory: {}, predicted: {} });
  }
  const horizon = new Date(today.getFullYear(), today.getMonth() + count, 1);
  const byKey = Object.fromEntries(out.map((m) => [m.key, m]));

  // A category with a live recurring bill has a known future cadence — its
  // real schedule (below) is authoritative, so the averaged fallback must
  // never pad in the months it doesn't recur.
  const recurringCategories = new Set(
    state.bills.filter((b) => b.recurrence !== "once").map((b) => b.category)
  );

  // Known/scheduled amounts from real bills.
  const scheduled = {};
  out.forEach((m) => (scheduled[m.key] = {}));
  state.bills.forEach((bill) => {
    if (bill.recurrence !== "once") {
      const current = dateFromInput(bill.dueDate).getTime();
      const later = projectedAmount(bill);
      projectOccurrences(bill, today, horizon).forEach((d) => {
        const k = monthBucketKey(new Date(d.getFullYear(), d.getMonth(), 1));
        // This cycle uses its real amount; later cycles use the recent average.
        const value = d.getTime() === current ? billAmount(bill) : later;
        if (scheduled[k]) scheduled[k][bill.category] = (scheduled[k][bill.category] || 0) + value;
      });
    } else {
      const d = dateFromInput(bill.dueDate);
      const k = monthBucketKey(new Date(d.getFullYear(), d.getMonth(), 1));
      if (!scheduled[k]) return;
      const isCurrent = k === out[0].key;
      if (bill.status === "unpaid" || (bill.status === "paid" && isCurrent)) {
        scheduled[k][bill.category] = (scheduled[k][bill.category] || 0) + billAmount(bill);
      }
    }
  });

  const cats = new Set(Object.keys(rates));
  out.forEach((m) => Object.keys(scheduled[m.key]).forEach((c) => cats.add(c)));

  out.forEach((m) => {
    const sched = scheduled[m.key] || {};
    cats.forEach((c) => {
      const known = sched[c] || 0;
      const val = known > 0 ? known : (recurringCategories.has(c) ? 0 : (rates[c] || 0));
      if (val > 0) {
        m.byCategory[c] = (m.byCategory[c] || 0) + val;
        m.predicted[c] = known <= 0; // true when this figure is modelled, not scheduled
        m.total += val;
      }
    });
  });
  return out;
}

// Actual (not projected) spend for the `count` calendar months before the
// current one, taken straight from real bills by their due date - the same
// records the app already keeps once a recurring bill is marked paid and
// rolls to its next occurrence. This is what makes past months in the
// cash-flow chart "real" history rather than a guess.
function historyMonths(count = 6) {
  const today = startOfDay(new Date());
  const out = [];
  for (let i = count; i >= 1; i--) {
    const ref = new Date(today.getFullYear(), today.getMonth() - i, 1);
    out.push({ key: monthBucketKey(ref), date: ref, total: 0, byCategory: {}, actual: true });
  }
  const byKey = Object.fromEntries(out.map((m) => [m.key, m]));
  // Actual spending: only bills that were paid, counted in the month they
  // were paid (an unpaid overdue bill isn't money spent).
  state.bills.forEach((bill) => {
    if (bill.status !== "paid") return;
    const d = dateFromInput(bill.paidAt || bill.dueDate);
    const k = monthBucketKey(new Date(d.getFullYear(), d.getMonth(), 1));
    const m = byKey[k];
    if (!m) return;
    m.byCategory[bill.category] = (m.byCategory[bill.category] || 0) + billAmount(bill);
    m.total += billAmount(bill);
  });
  return out;
}

function projectOccurrences(bill, from, to) {
  const dates = [];
  const rec = RECURRENCE[bill.recurrence] || RECURRENCE.once;
  const anchorDay = normalizeAnchorDay(bill.anchorDay, bill.dueDate);
  let cursor = dateFromInput(bill.dueDate);
  // Skip already-paid one-offs from forecast; recurring keep projecting future copies.
  if (bill.recurrence === "once") {
    if (bill.status === "unpaid" && cursor >= startOfDay(from) && cursor < to) dates.push(cursor);
    return dates;
  }
  // Advance cursor to >= from
  let guard = 0;
  while (cursor < startOfDay(from) && guard < 500) { cursor = advance(cursor, rec, anchorDay); guard++; }
  guard = 0;
  while (cursor < to && guard < 500) { dates.push(cursor); cursor = advance(cursor, rec, anchorDay); guard++; }
  return dates;
}

// Advance a due date by one recurrence step. For month-based cadences the
// series stays anchored to its original day-of-month and is clamped to the last
// valid day of short months, so a "31st" bill goes 31 Jan -> 28 Feb -> 31 Mar
// instead of overflowing into March and permanently drifting.
function advance(date, rec, anchorDay) {
  if (rec.days) return addDays(date, rec.days);
  const anchor = clampDay(anchorDay) || date.getDate();
  const target = new Date(date.getFullYear(), date.getMonth() + rec.months, 1);
  const daysInMonth = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return startOfDay(new Date(target.getFullYear(), target.getMonth(), Math.min(anchor, daysInMonth)));
}

function clampDay(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : 0;
}

function normalizeAnchorDay(value, dueDate) {
  const clamped = clampDay(value);
  if (clamped) return clamped;
  if (dueDate) {
    const parts = String(dueDate).split("-").map(Number);
    if (parts.length === 3 && clampDay(parts[2])) return parts[2];
  }
  return startOfDay(new Date()).getDate();
}

function categoryBreakdown(months = 3) {
  const forecast = forecastMonths(months);
  const totals = {};
  forecast.forEach((m) => {
    Object.entries(m.byCategory).forEach(([cat, val]) => { totals[cat] = (totals[cat] || 0) + val; });
  });
  const grand = Object.values(totals).reduce((a, b) => a + b, 0);
  const ordered = [...categoryIds(), ...Object.keys(totals)].filter((c, i, a) => a.indexOf(c) === i);
  const rows = ordered.filter((c) => totals[c]).map((c) => ({ cat: c, value: totals[c], pct: grand ? totals[c] / grand : 0 }));
  return { rows: rows.sort((a, b) => b.value - a.value), total: grand };
}

function recentActivity(limit = 5) {
  const items = [];
  state.bills.forEach((b) => {
    if (b.status === "paid" && b.paidAt) items.push({ ts: b.paidAt, kind: "paid", bill: b, text: `${b.biller} paid`, sub: `${formatDisplayDate(b.paidAt)} \u2022 ${money(billAmount(b))}` });
    if (b.rescheduleNotes) items.push({ ts: b.dueDate, kind: "rescheduled", bill: b, text: `${b.biller} rescheduled`, sub: `New date: ${formatDisplayDate(b.dueDate)}` });
    items.push({ ts: b.createdAt?.slice(0, 10) || b.dueDate, kind: "added", bill: b, text: `${b.biller} added`, sub: `${money(billAmount(b))} \u2022 ${relativeDue(b)}` });
  });
  return items.sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, limit);
}

function insights() {
  const out = [];
  const overdue = overdueBills();
  const soon = billsDueWithin(7);
  if (!overdue.length) out.push({ tone: "good", title: "You're on track", body: "No overdue bills \u2014 nicely cleared." });
  else out.push({ tone: "bad", title: `${overdue.length} overdue bill${overdue.length === 1 ? "" : "s"}`, body: `${money(sumAmt(overdue))} needs attention.` });
  if (soon.length) out.push({ tone: "warn", title: `${soon.length} bill${soon.length === 1 ? "" : "s"} due within 7 days`, body: `${money(sumAmt(soon))} coming up soon.` });
  const breakdown = categoryBreakdown(3);
  if (breakdown.rows.length) {
    const top = breakdown.rows[0];
    out.push({ tone: "info", title: `${catMeta(top.cat).label} is your biggest category`, body: `${money(top.value)} projected over 3 months.` });
  }
  return out.slice(0, 3);
}
