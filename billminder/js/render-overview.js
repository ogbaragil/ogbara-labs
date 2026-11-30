/* Cleared — Shared render helpers, month grouping and the Overview screen.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ---------------- render ---------------- */
function render() {
  const signedIn = hasActiveSession();
  $("#authScreen").hidden = signedIn;
  $("#appShell").hidden = !signedIn;
  if (!signedIn) return;
  const v = state.view;
  const heads = {
    overview: [`${greeting()}, ${firstName()}\u00a0\u{1F44B}`, "Here's what's happening with your bills."],
    bills: ["Bills", "Manage and track all your bills in one place."],
    calendar: ["Calendar", "Tap a day to open its bills."],
    more: ["Settings", ""]
  };
  const head = heads[v] || heads.overview;
  $("#greetingName").textContent = head[0];
  const subEl = $(".appbar-sub"); if (subEl) subEl.textContent = head[1];
  updateReminderBadge();
  if (v === "overview") renderOverview();
  else if (v === "bills") renderBills();
  else if (v === "calendar") renderCalendarScreen();
  else if (v === "more") renderMore();
  updateSyncChip();
}

/* ---------------- shared helpers ---------------- */
function sumAmt(list) { return list.reduce((t, b) => t + billAmount(b), 0); }
function byDue(a, b) { return dateFromInput(a.dueDate) - dateFromInput(b.dueDate); }
function dueTodayBills() { const t = startOfDay(new Date()); return state.bills.filter((b) => needsAction(b) && dueOn(b, t)); }
function paidThisMonth() {
  const n = new Date();
  return state.bills.filter((b) => {
    if (b.status !== "paid" || !b.paidAt) return false;
    const d = dateFromInput(b.paidAt);
    return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth();
  });
}
// After this month AND after the next 7 days, so near month-end a bill
// isn't listed both under "Due this week" and here.
function billsLaterThanMonth() {
  const t = startOfDay(new Date());
  const end = new Date(t.getFullYear(), t.getMonth() + 1, 0);
  const after = new Date(Math.max(end.getTime(), addDays(t, 7).getTime()));
  return state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) > after).sort(byDue);
}
function unpaidSorted() { return state.bills.filter((b) => b.status === "unpaid").sort(byDue); }

/* -------- month grouping (Upcoming / Paid tabs) -------- */
function monthKeyFromInput(value) {
  const d = dateFromInput(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function monthLabelFromKey(key) {
  const [y, m] = key.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date(y, m - 1, 1));
}
// Groups bills by the month of `dateField`, sorted by month (asc/desc),
// with each group's bills also sorted and a per-month subtotal.
function groupBillsByMonth(bills, dateField, order = "asc") {
  const map = new Map();
  bills.forEach((b) => {
    const raw = b[dateField];
    if (!raw) return;
    const key = monthKeyFromInput(raw);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(b);
  });
  const keys = [...map.keys()].sort((a, b) => (order === "asc" ? a.localeCompare(b) : b.localeCompare(a)));
  return keys.map((key) => {
    const groupBills = map.get(key).slice().sort((a, b) => {
      const cmp = String(a[dateField] || "").localeCompare(String(b[dateField] || ""));
      return order === "asc" ? cmp : -cmp;
    });
    return { key, label: monthLabelFromKey(key), bills: groupBills, total: sumAmt(groupBills) };
  });
}
function renderMonthGroups(groups, toneClass) {
  if (!groups.length) return "";
  return groups.map((g) => `<section class="group" data-group="month-${g.key}">
    <div class="group-head">
      <span class="gh-left ${toneClass}">${escapeHtml(g.label)} (${g.bills.length})</span>
      <span class="gh-right"><span class="month-group-total ${toneClass}">${money(g.total)}</span></span>
    </div>
    <div class="group-body">${g.bills.map(billRow).join("")}</div>
  </section>`).join("");
}
function updateReminderBadge() {
  const n = overdueBills().length + dueTodayBills().length + awaitingBills().length;
  const b = $("#reminderBadge");
  if (b) { b.hidden = n === 0; b.textContent = n > 9 ? "9+" : String(n); }
}
function billInitial(bill) { return (String(bill.biller).trim()[0] || "?").toUpperCase(); }
function catOf(bill) { return catMeta(bill.category); }
function billIcon(bill) { return `<span class="bill-ic" style="background:${catOf(bill).color}">${escapeHtml(billInitial(bill))}</span>`; }
const CHEV = '<span class="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 6 6 6-6 6"/></svg></span>';
const IC_CAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 9h18M8 3v4M16 3v4"/></svg>';
const IC_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>';

function statusPill(bill) {
  const st = billStatus(bill);
  const txt = relativeDue(bill);
  let cls = "pill-blue";
  if (st === "overdue" || st === "due-today") cls = "pill-red";
  else if (st === "awaiting") cls = "pill-purple";
  else if (st === "paid") cls = "pill-green";
  else if (st === "due-soon") cls = (txt === "Due tomorrow") ? "pill-orange" : "pill-blue";
  return `<span class="bill-pill ${cls}">${escapeHtml(txt)}</span>`;
}

function billRow(bill) {
  return `<button class="bill-row" data-bill-open="${bill.id}" type="button">
    ${billIcon(bill)}
    <span class="bill-main">
      <span class="bill-name">${escapeHtml(bill.biller)}</span>
      <span class="bill-sub">${escapeHtml(catOf(bill).label)} \u00b7 ${escapeHtml(RECURRENCE[bill.recurrence].label)}${autoPending(bill) ? ` \u00b7 <span class="auto-tag">Auto-debit</span>` : ""}</span>
      ${statusPill(bill)}
    </span>
    <span class="bill-right"><span class="bill-amt">${money(billAmount(bill))}</span>${CHEV}</span>
  </button>`;
}

function bindRows(root) {
  $$("[data-bill-open]", root).forEach((r) => r.addEventListener("click", () => openDetailSheet(r.dataset.billOpen)));
}

/* extraction spinner */
function setExtracting(on) {
  const s = $("#extractSpin");
  if (s) { s.hidden = !on; s.classList.toggle("spinning", on); }
}

/* ===================== OVERVIEW ===================== */
function renderOverview() {
  renderHero();
  renderTiles();
  renderOvUpcoming();
  renderMonthOverview();
  renderForecast();
}

function renderForecast() {
  const el = $("#ovForecast");
  if (!el) return;
  el.className = "panel forecast-card";
  const now = new Date();
  const past = historyMonths(6);
  const future = forecastMonths(6);
  const months = [...past, ...future];
  const max = Math.max(1, ...months.map((m) => m.total));
  const futureTotal = future.reduce((s, m) => s + m.total, 0);
  const pastTotal = past.reduce((s, m) => s + m.total, 0);
  const shortMonth = new Intl.DateTimeFormat(undefined, { month: "short" });
  const fullMonth = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });

  if (futureTotal <= 0 && pastTotal <= 0) {
    el.innerHTML = `<div class="panel-head"><h2>Cash-flow forecast</h2></div>
      <div class="empty-inline">Add a few bills and Cleared will learn your spending per category and predict the next 6 months \u2014 even for months you haven't entered yet.</div>`;
    return;
  }

  const nowIdx = months.findIndex((m) => m.date.getFullYear() === now.getFullYear() && m.date.getMonth() === now.getMonth());

  const bars = months.map((m, idx) => {
    const isNow = idx === nowIdx;
    const h = m.total ? Math.max(Math.round((m.total / max) * 100), 6) : 2;
    const cls = isNow ? "now" : m.actual ? "past" : "";
    return `<button class="fc-col" data-fc-idx="${idx}" type="button" aria-label="${escapeHtml(fullMonth.format(m.date))}: ${money(m.total)}">
      <span class="fc-amt">${m.total ? money0(m.total) : ""}</span>
      <span class="fc-bar-wrap"><span class="fc-bar ${cls}" style="height:${h}%"></span></span>
      <span class="fc-month">${escapeHtml(shortMonth.format(m.date))}</span>
    </button>`;
  }).join("");

  const breakdown = categoryBreakdown(6);
  const legend = breakdown.rows.slice(0, 3).map((r) =>
    `<span class="fc-leg"><i style="background:${catMeta(r.cat).color}"></i>${escapeHtml(catMeta(r.cat).label)} ${Math.round(r.pct * 100)}%</span>`
  ).join("");

  el.innerHTML = `<div class="panel-head"><h2>Cash-flow forecast</h2><span class="fc-total">${money0(futureTotal)} <small>predicted, 6 mo</small></span></div>
    <div class="fc-scroll"><div class="fc-chart" id="fcChart">${bars}</div></div>
    <p class="fc-hint">\u2190 Scroll to browse past and future months \u2192</p>
    ${legend ? `<div class="fc-legend">${legend}</div>` : ""}
    <div class="fc-detail" id="fcDetail"></div>`;

  const chart = $("#fcChart", el);

  $$("[data-fc-idx]", el).forEach((btn) => btn.addEventListener("click", () => {
    const m = months[Number(btn.dataset.fcIdx)];
    const detail = $("#fcDetail", el);
    if (!m || !detail) return;
    const cats = Object.entries(m.byCategory).sort((a, b) => b[1] - a[1]);
    const tag = m.actual ? "actual" : "predicted";
    detail.innerHTML = cats.length
      ? `<div class="fc-detail-head">${escapeHtml(fullMonth.format(m.date))} \u00b7 ${money(m.total)} <small class="fc-detail-tag">${tag}</small></div>` +
        cats.map(([c, v]) => `<div class="fc-detail-row"><span><i style="background:${catMeta(c).color}"></i>${escapeHtml(catMeta(c).label)}</span><strong>${money(v)}</strong></div>`).join("")
      : `<div class="fc-detail-head">${escapeHtml(fullMonth.format(m.date))} \u00b7 nothing ${m.actual ? "recorded" : "projected"}</div>`;
    $$(".fc-col", el).forEach((c) => c.classList.toggle("sel", c === btn));
  }));

  // Land the scroll with "now" a couple of columns in from the left, so both
  // the trailing history and the upcoming forecast are reachable by scrolling.
  requestAnimationFrame(() => {
    if (nowIdx < 0 || !chart.children.length) return;
    const col = chart.children[0].getBoundingClientRect().width + 8;
    chart.parentElement.scrollLeft = Math.max(0, (nowIdx - 1) * col);
  });
}

// Bills that belong on the top dashboard card: anything overdue, due today,
// or due soon (the things that actually need attention right now), soonest
// first. "Upcoming"/far-out bills don't clutter the slider.
function heroBills() {
  // Automatic bills only appear here once their debit date arrives, to ask
  // whether the money came out.
  return state.bills
    .filter((b) => needsAction(b) || awaitingConfirmation(b))
    .filter((b) => { const st = billStatus(b); return st === "overdue" || st === "due-today" || st === "due-soon" || st === "awaiting"; })
    .sort(byDue);
}

function heroCardHtml(bill) {
  const st = billStatus(bill);
  if (st === "awaiting") {
    return `<div class="hero calm" data-hero-card>
    <div class="hero-top">
      <span class="hero-ring">?</span>
      <div class="hero-body">
        <p class="hero-eyebrow">DID IT COME OUT?</p>
        <div class="hero-biller">${escapeHtml(bill.biller)}</div>
        <div class="hero-amount">${money(billAmount(bill))}</div>
        <p class="hero-meta">Debit due ${escapeHtml(formatDisplayDate(bill.dueDate))}${bill.debitAccountLabel ? ` from ${escapeHtml(bill.debitAccountLabel)}` : ""}</p>
      </div>
      <span class="hero-chip" style="background:${catOf(bill).color}">${escapeHtml(billInitial(bill))}</span>
    </div>
    <div class="hero-actions">
      <button class="btn primary" data-confirm-debit="${bill.id}" type="button">Yes, it came out</button>
      <button class="btn outline" data-missed-debit="${bill.id}" type="button">No</button>
    </div>
  </div>`;
  }
  const urgent = st === "overdue" || st === "due-today";
  const cls = urgent ? "danger" : "calm";
  const eyebrow = st === "overdue" ? "OVERDUE" : st === "due-today" ? "DUE TODAY" : "DUE SOON";
  return `<div class="hero ${cls}" data-hero-card>
    <div class="hero-top">
      <span class="hero-ring">${urgent ? "!" : "\u2022"}</span>
      <div class="hero-body">
        <p class="hero-eyebrow">${eyebrow}</p>
        <div class="hero-biller">${escapeHtml(bill.biller)}</div>
        <div class="hero-amount">${money(billAmount(bill))}</div>
        <p class="hero-meta">${bill.debitMissed ? "Debit didn't go through \u00b7 " : ""}${escapeHtml(RECURRENCE[bill.recurrence].label)} bill \u00b7 <b>${escapeHtml(relativeDue(bill))}</b></p>
      </div>
      <span class="hero-chip" style="background:${catOf(bill).color}">${escapeHtml(billInitial(bill))}</span>
    </div>
    <div class="hero-actions">
      <button class="btn ${urgent ? "danger" : "primary"}" data-hero-pay="${bill.id}" type="button">Mark paid</button>
      <button class="btn outline" data-hero-view="${bill.id}" type="button">View bill</button>
    </div>
  </div>`;
}

function renderHero() {
  const el = $("#ovHero");
  const bills = heroBills();

  if (!bills.length) {
    el.className = "hero-wrap";
    el.innerHTML = `<div class="hero ok"><div class="hero-top">
      <span class="hero-ring">\u2713</span>
      <div class="hero-body"><p class="hero-eyebrow">ALL CLEAR</p>
      <div class="hero-biller">You're all caught up</div>
      <p class="hero-meta">No overdue or due-soon bills right now. Nicely cleared.</p></div></div></div>`;
    return;
  }

  if (!Number.isInteger(state.heroIndex) || state.heroIndex >= bills.length) state.heroIndex = 0;

  el.className = "hero-wrap";
  const multi = bills.length > 1;
  const dots = bills.map((_, i) => `<button class="hero-dot" data-hero-dot="${i}" type="button" aria-label="Slide ${i + 1} of ${bills.length}"></button>`).join("");
  el.innerHTML = `<div class="hero-carousel">
      <div class="hero-track" id="heroTrack">${bills.map(heroCardHtml).join("")}</div>
      ${multi ? `<button class="hero-nav prev" data-hero-nav="prev" type="button" aria-label="Previous bill">\u2039</button>
      <button class="hero-nav next" data-hero-nav="next" type="button" aria-label="Next bill">\u203a</button>` : ""}
    </div>
    ${multi ? `<div class="hero-dots"><span class="hero-count">${bills.length} need attention</span><span class="hero-dot-row">${dots}</span></div>` : ""}`;

  const track = $("#heroTrack", el);

  $$("[data-hero-pay]", el).forEach((b) => b.addEventListener("click", () => {
    const bl = state.bills.find((x) => x.id === b.dataset.heroPay);
    if (bl) openPaidModal(bl);
  }));
  $$("[data-hero-view]", el).forEach((b) => b.addEventListener("click", () => openDetailSheet(b.dataset.heroView)));
  bindDebitButtons(el);

  if (!multi) return;

  const updateDots = () => $$("[data-hero-dot]", el).forEach((d, i) => d.classList.toggle("active", i === state.heroIndex));
  const goTo = (i) => {
    state.heroIndex = Math.max(0, Math.min(bills.length - 1, i));
    track.scrollTo({ left: state.heroIndex * track.clientWidth, behavior: "smooth" });
    updateDots();
  };

  $$("[data-hero-dot]", el).forEach((d) => d.addEventListener("click", () => goTo(Number(d.dataset.heroDot))));
  $("[data-hero-nav='prev']", el)?.addEventListener("click", () => goTo(state.heroIndex - 1));
  $("[data-hero-nav='next']", el)?.addEventListener("click", () => goTo(state.heroIndex + 1));

  let scrollTimer;
  track.addEventListener("scroll", () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      state.heroIndex = Math.max(0, Math.min(bills.length - 1, Math.round(track.scrollLeft / track.clientWidth)));
      updateDots();
    }, 100);
  });

  requestAnimationFrame(() => { track.scrollLeft = state.heroIndex * track.clientWidth; updateDots(); });
}

function renderTiles() {
  const t = startOfDay(new Date());
  const dt = dueTodayBills();
  const wk = state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) > t && dateFromInput(b.dueDate) <= addDays(t, 7));
  const mo = toPayThisMonth(), pd = paidThisMonth();
  const monthEnd = new Date(t.getFullYear(), t.getMonth() + 1, 0);
  const autoIn = (from, to) => state.bills.filter((b) => autoPending(b) && dateFromInput(b.dueDate) >= from && dateFromInput(b.dueDate) <= to);
  const tiles = [
    { focus: "today", label: "Due today", amt: sumAmt(dt), n: dt.length, auto: autoIn(t, t), tone: "red", ic: IC_CAL },
    { focus: "week", label: "Due this week", amt: sumAmt(wk), n: wk.length, auto: autoIn(addDays(t, 1), addDays(t, 7)), tone: "orange", ic: IC_CAL },
    { focus: "month", label: "To pay this month", amt: sumAmt(mo), n: mo.length, auto: autoIn(t, monthEnd), tone: "blue", ic: IC_CAL },
    { focus: "paidmonth", label: "Paid this month", amt: sumAmt(pd), n: pd.length, auto: [], tone: "green", ic: IC_CHECK, done: true }
  ];
  const wrap = $("#ovStats");
  wrap.className = "tiles";
  wrap.innerHTML = tiles.map((t) => `<button class="tile tone-${t.tone}" data-focus="${t.focus}" type="button">
    <span class="tile-ic">${t.ic}</span>
    <span class="tile-label">${t.label}</span>
    <span class="tile-amt">${money(t.amt)}</span>
    <span class="tile-n">${t.n} ${t.done ? "paid" : "to pay"}</span>${t.auto.length ? `<span class="tile-n tile-auto">+${money0(sumAmt(t.auto))} automatic</span>` : ""}
  </button>`).join("");
  $$("[data-focus]", wrap).forEach((b) => b.addEventListener("click", () => {
    clearBillFilters(); state.billsFocus = b.dataset.focus;
    showView("bills");
  }));
}

function renderOvUpcoming() {
  const el = $("#ovUpcoming");
  el.className = "panel";
  const toPay = state.bills.filter(needsAction).sort(byDue);
  const auto = autoUpcomingBills();
  const noMethod = needsMethodBills();
  const body = toPay.length ? toPay.slice(0, 3).map(billRow).join("") : `<div class="empty-inline">Nothing you need to pay right now.</div>`;
  el.innerHTML = `${noMethod.length ? `<button class="method-banner" data-focus="nomethod" type="button">${noMethod.length} bill${noMethod.length === 1 ? " doesn't" : "s don't"} say how ${noMethod.length === 1 ? "it's" : "they're"} paid yet \u2014 review</button>` : ""}
    <div class="panel-head"><h2>You need to pay</h2><button class="link" data-go="calendar" type="button">See calendar</button></div>
    <div class="list">${body}</div>
    ${toPay.length > 3 ? `<div class="list-foot"><button class="link" data-go="bills" type="button">See all bills to pay (${toPay.length})</button></div>` : ""}
    ${auto.length ? `<div class="panel-head auto-head"><h2>Debits automatically</h2><span class="muted">${money(sumAmt(auto))}</span></div>
    <div class="list">${auto.slice(0, 3).map(billRow).join("")}</div>
    ${auto.length > 3 ? `<div class="list-foot"><button class="link" data-focus="auto" type="button">See all automatic debits (${auto.length})</button></div>` : ""}` : ""}`;
  bindRows(el);
  $$("[data-go]", el).forEach((b) => b.addEventListener("click", () => { state.billsFocus = null; showView(b.dataset.go); }));
  $$("[data-focus]", el).forEach((b) => b.addEventListener("click", () => { clearBillFilters(); state.billsFocus = b.dataset.focus; showView("bills"); }));
}

// "Yes, it came out" / "No" on an automatic bill whose debit date has arrived.
function bindDebitButtons(root) {
  $$("[data-confirm-debit]", root).forEach((b) => b.addEventListener("click", () => confirmDebit(b.dataset.confirmDebit, true)));
  $$("[data-missed-debit]", root).forEach((b) => b.addEventListener("click", () => confirmDebit(b.dataset.missedDebit, false)));
}

function confirmDebit(billId, cameOut) {
  const bill = state.bills.find((b) => b.id === billId);
  if (!bill) return;
  closeDetailSheet();
  if (cameOut) {
    applyPaid(bill, bill.dueDate, "Automatic debit confirmed", billAmount(bill));
    return;
  }
  // It didn't come out: the bill now needs paying by hand.
  bill.debitMissed = true;
  markBillDirty(bill);
  render();
  scheduleSync();
}

function renderMonthOverview() {
  const el = $("#ovMonth");
  const ratio = clearedRatio();
  const pct = Math.round(ratio * 100);
  const remain = toPayThisMonth();
  const onTrack = overdueBills().length === 0;
  const C = 2 * Math.PI * 33;
  const dash = (C * Math.max(0, Math.min(1, ratio)));
  el.innerHTML = `<div class="panel-head" style="padding:0 2px 8px;margin:0"><h2>This month overview</h2></div>
  <div class="month-card ${onTrack ? "" : "behind"}">
    <div class="month-gauge">
      <svg viewBox="0 0 76 76"><circle class="gtrack" cx="38" cy="38" r="33"/>
      <circle class="gfill" cx="38" cy="38" r="33" stroke-dasharray="${dash.toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 38 38)"/></svg>
      <span>${pct}%</span>
    </div>
    <div class="month-copy">
      <h3>${onTrack ? "You're on track!" : "Action needed"}</h3>
      <p>${onTrack ? `You've paid ${pct}% of this month's bills.` : `${overdueBills().length} overdue \u2014 clear ${overdueBills().length === 1 ? "it" : "them"} to get back on track.`}</p>
    </div>
    <div class="month-remain">
      <div class="rl">Remaining</div>
      <div class="rv">${money(sumAmt(remain))}</div>
      <div class="rn">${remain.length} to pay${(() => { const a = state.bills.filter((b) => autoPending(b) && monthKeyFromInput(b.dueDate) === monthKeyFromInput(formatDatePartsFromDate(new Date()))); return a.length ? ` \u00b7 +${money0(sumAmt(a))} auto` : ""; })()}</div>
    </div>
  </div>`;
}

function renderQuickActions() {
  const el = $("#ovActions");
  el.className = "actions";
  const histIc = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 4v4h4"/><path d="M12 8v4l2.5 1.5"/></svg>';
  const bellIc = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6Z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>';
  const acts = [
    { ic: IC_CAL, title: "Calendar", sub: "View due dates", go: "calendar" },
    { ic: histIc, title: "Bill history", sub: "Past payments", tab: "paid" },
    { ic: bellIc, title: "Reminders", sub: "Manage alerts", go: "more" }
  ];
  el.innerHTML = acts.map((a, i) => `<button class="action-tile" data-act="${i}" type="button">
    <span class="action-ic">${a.ic}</span>
    <span class="action-title">${a.title}</span>
    <span class="action-sub">${a.sub}</span>
  </button>`).join("");
  $$("[data-act]", el).forEach((btn, i) => btn.addEventListener("click", () => {
    const a = acts[i];
    if (a.tab) { clearBillFilters(); state.billsTab = a.tab; showView("bills"); } else { showView(a.go); }
  }));
}
