/* Cleared — Bills, Calendar and More screens.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ===================== BILLS ===================== */
function focusCollection(key) {
  const t = startOfDay(new Date());
  if (key === "today") return { title: "Due today", bills: dueTodayBills().slice().sort(byDue) };
  if (key === "week") return { title: "Due this week", bills: state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) > t && dateFromInput(b.dueDate) <= addDays(t, 7)).sort(byDue) };
  if (key === "auto") return { title: "Debits automatically", bills: [...awaitingBills(), ...autoUpcomingBills()] };
  if (key === "nomethod") return { title: "Choose how these are paid", bills: needsMethodBills() };
  if (key === "month") return { title: "To pay this month", bills: toPayThisMonth() };
  if (key === "paidmonth") return { title: "Paid this month", bills: paidThisMonth().slice().sort((a, b) => String(b.paidAt || "").localeCompare(String(a.paidAt || ""))) };
  return null;
}

/* ---- search and filters (Phase 5a) ----
   Search looks at the biller, notes, reference and category name. Filters
   narrow by category and by how a bill is paid. Either one switches the
   Bills screen to a single flat list of matches within the selected tab. */
function billsFilterActive() {
  return Boolean((state.billsQuery || "").trim() || state.billsCat || state.billsPay);
}

function billMatchesFilters(bill) {
  if (state.billsCat && bill.category !== state.billsCat) return false;
  if (state.billsPay) {
    const m = bill.paymentMethod || "unknown";
    if (state.billsPay === "auto" && !isAutomatic(bill)) return false;
    if (state.billsPay === "unknown" && m !== "unknown") return false;
    if (state.billsPay === "manual" && (isAutomatic(bill) || m === "unknown")) return false;
  }
  const words = (state.billsQuery || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [bill.biller, bill.notes, bill.reference, catOf(bill).label].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

function billsForTab(tab) {
  const byPaidDesc = (a, b) => String(b.paidAt || "").localeCompare(String(a.paidAt || ""));
  const paid = () => state.bills.filter((b) => b.status === "paid").sort(byPaidDesc);
  if (tab === "due") return [...overdueBills().slice().sort(byDue), ...billsDueWithin(7).slice().sort(byDue)];
  if (tab === "paid") return paid();
  if (tab === "upcoming") return unpaidSorted();
  return [...unpaidSorted(), ...paid()];
}

function clearBillFilters() {
  state.billsQuery = ""; state.billsCat = ""; state.billsPay = "";
  const s = $("#billsSearch"); if (s) s.value = "";
}

function syncFilterControls() {
  const sel = $("#billsCatFilter");
  if (sel) {
    // Only categories that are actually in use, plus the one selected.
    const used = new Set(state.bills.map((b) => b.category));
    if (state.billsCat) used.add(state.billsCat);
    const ids = [...CATEGORY_ORDER, ...customCategories().map((c) => c.id)].filter((id) => used.has(id));
    const html = `<option value="">All categories</option>${ids.map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(catMeta(id).label)}</option>`).join("")}`;
    if (sel.innerHTML !== html) sel.innerHTML = html;
    sel.value = state.billsCat || "";
  }
  const pay = $("#billsPayFilter"); if (pay) pay.value = state.billsPay || "";
  const dot = $("#billsFilterDot"); if (dot) dot.hidden = !(state.billsCat || state.billsPay);
}

function renderFilteredBills(wrap) {
  const results = billsForTab(state.billsTab).filter(billMatchesFilters);
  const n = results.length;
  const head = `<div class="focus-head"><div><span class="focus-title">${n ? `${n} match${n === 1 ? "" : "es"}` : "No matches"}</span>${n ? ` <span class="focus-count">${money(sumAmt(results))}</span>` : ""}</div><button class="link" id="filtersClear" type="button">Clear</button></div>`;
  const body = n
    ? `<div class="group-body" style="margin-bottom:18px">${results.map(billRow).join("")}</div>`
    : `<div class="empty-state"><h3>Nothing matches</h3><p>Try a different word, or clear the filters.</p></div>`;
  wrap.innerHTML = head + body;
  bindRows(wrap);
  $("#filtersClear", wrap)?.addEventListener("click", () => { clearBillFilters(); renderBills(); $("#billsSearch")?.focus(); });
}

function renderBills() {
  $$("#billsTabs button").forEach((b) => b.classList.toggle("is-selected", b.dataset.tab === state.billsTab));
  const due = billsDueWithin(7);
  const overdue = overdueBills().slice().sort(byDue);
  const badge = $("#dueSoonBadge"); if (badge) { const n = overdue.length + due.length; badge.textContent = n ? String(n) : ""; }
  renderBillsSummary();
  syncFilterControls();
  const wrap = $("#billsGroups");
  const tab = state.billsTab;

  if (billsFilterActive()) { state.billsFocus = null; renderFilteredBills(wrap); return; }

  if (state.billsFocus) {
    const coll = focusCollection(state.billsFocus);
    if (coll) {
      const body = coll.bills.length
        ? `<div class="group-body" style="margin-bottom:18px">${coll.bills.map(billRow).join("")}</div>`
        : `<div class="empty-state"><h3>Nothing here</h3><p>No bills in this group right now.</p></div>`;
      wrap.innerHTML = `<div class="focus-head"><div><span class="focus-title">${escapeHtml(coll.title)}</span> <span class="focus-count">${coll.bills.length}</span></div><button class="link" id="focusClear" type="button">Show all bills</button></div>${body}`;
      bindRows(wrap);
      $("#focusClear", wrap)?.addEventListener("click", () => { state.billsFocus = null; state.billsTab = "all"; renderBills(); });
      return;
    }
  }

  if (tab === "due") {
    wrap.innerHTML = listOrEmpty([...overdue, ...due.slice().sort(byDue)], "Nothing overdue or due soon.");
  } else if (tab === "paid") {
    const paid = state.bills.filter((b) => b.status === "paid");
    if (!paid.length) {
      wrap.innerHTML = `<div class="empty-state"><h3>Nothing here</h3><p>No paid bills yet.</p></div>`;
    } else {
      // Most recently paid month first.
      wrap.innerHTML = renderMonthGroups(groupBillsByMonth(paid, "paidAt", "desc"), "gh-green");
    }
  } else if (tab === "upcoming") {
    const upcoming = unpaidSorted();
    if (!upcoming.length) {
      wrap.innerHTML = `<div class="empty-state"><h3>Nothing here</h3><p>Nothing upcoming.</p></div>`;
    } else {
      // All upcoming (unpaid) bills, grouped by due-date month, earliest first.
      wrap.innerHTML = renderMonthGroups(groupBillsByMonth(upcoming, "dueDate", "asc"), "gh-blue");
    }
  } else {
    const t = startOfDay(new Date());
    const today = dueTodayBills();
    const week = state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) > t && dateFromInput(b.dueDate) <= addDays(t, 7)).sort(byDue);
    const monthEnd = new Date(t.getFullYear(), t.getMonth() + 1, 0);
    const month = state.bills.filter((b) => needsAction(b) && dateFromInput(b.dueDate) > addDays(t, 7) && dateFromInput(b.dueDate) <= monthEnd).sort(byDue);
    const later = billsLaterThanMonth();
    let html = "";
    html += renderGroup("awaiting", "Did these come out?", awaitingBills(), "gh-purple");
    html += renderGroup("overdue", "Overdue", overdue, "gh-red");
    html += renderGroup("today", "Due today", today, "gh-red");
    html += renderGroup("week", "Due this week", week, "gh-orange");
    html += renderGroup("month", "Due this month", month, "gh-blue");
    html += renderGroup("later", "Upcoming (later)", later, "gh-gray");
    html += renderGroup("auto", "Debits automatically", autoUpcomingBills(), "gh-gray");
    wrap.innerHTML = html || `<div class="empty-state"><h3>No bills yet</h3><p>Add a statement or bill and Cleared will track it.</p><button class="btn primary" id="emptyAdd" type="button">Add a bill</button></div>`;
    bindGroups(wrap);
  }
  bindRows(wrap);
  $("#emptyAdd", wrap)?.addEventListener("click", () => openBillSheet());
}

function listOrEmpty(bills, emptyMsg) {
  if (!bills.length) return `<div class="empty-state"><h3>Nothing here</h3><p>${escapeHtml(emptyMsg)}</p></div>`;
  return `<div class="group-body" style="margin-bottom:18px">${bills.map(billRow).join("")}</div>`;
}

function renderBillsSummary() {
  const mo = toPayThisMonth(), pd = paidThisMonth(), due = billsDueWithin(7), od = overdueBills();
  const chips = `${od.length ? `<span class="sum-over">${od.length} overdue</span>` : ""}${due.length ? `<span class="sum-soon">${due.length} due soon</span>` : ""}`;
  $("#billsSummary").innerHTML = `<div class="summary-card">
    <div class="sum-col"><span class="sum-label">To pay this month</span>
      <span class="sum-amt blue">${money(sumAmt(mo))}</span>
      <span class="sum-sub">${mo.length} bill${mo.length === 1 ? "" : "s"}</span>${chips ? `<span class="sum-chips">${chips}</span>` : ""}</div>
    <div class="sum-col"><span class="sum-label">Paid this month</span>
      <span class="sum-amt green">${money(sumAmt(pd))}</span>
      <span class="sum-sub">${pd.length} bill${pd.length === 1 ? "" : "s"}</span></div>
  </div>`;
}

function renderGroup(key, label, bills, toneClass) {
  if (!bills.length) return "";
  const collapsed = !!state.collapsed[key];
  const expanded = !!state.expanded[key];
  const shown = expanded ? bills : bills.slice(0, 3);
  const more = (bills.length > 3 && !expanded)
    ? `<div class="group-more"><button class="link" data-expand="${key}" type="button">View all ${bills.length} bills</button></div>` : "";
  return `<section class="group ${collapsed ? "collapsed" : ""}" data-group="${key}">
    <div class="group-head" data-toggle="${key}">
      <span class="gh-left ${toneClass}">${label} (${bills.length})</span>
      <span class="gh-right"><span class="group-total">${money(sumAmt(bills))}</span>
      <span class="gtoggle"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg></span></span>
    </div>
    <div class="group-body">${shown.map(billRow).join("")}${more}</div>
  </section>`;
}

function bindGroups(wrap) {
  $$("[data-toggle]", wrap).forEach((h) => h.addEventListener("click", () => {
    const k = h.dataset.toggle; state.collapsed[k] = !state.collapsed[k]; renderBills();
  }));
  $$("[data-expand]", wrap).forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation(); state.expanded[b.dataset.expand] = true; renderBills();
  }));
}

/* ===================== CALENDAR ===================== */
function renderCalendarScreen() {
  renderCalendar("#calendarFull", state.calendarMonth);
  renderCalendarDay();
}

function renderCalendar(target, monthDate) {
  const el = $(target); if (!el) return;
  const year = monthDate.getFullYear(), month = monthDate.getMonth();
  const first = new Date(year, month, 1);
  const startDow = (first.getDay() + 6) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const today = startOfDay(new Date());
  const title = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const dows = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<span class="cal-dow">${d}</span>`).join("");
  let cells = "";
  for (let i = 0; i < startDow; i++) cells += `<span class="cal-cell empty"></span>`;
  for (let d = 1; d <= days; d++) {
    const cd = startOfDay(new Date(year, month, d));
    const dayBills = state.bills.filter((b) => dueOn(b, cd));
    const isToday = cd.getTime() === today.getTime();
    const isSel = state.selectedDate && cd.getTime() === state.selectedDate.getTime();
    let dot = "";
    if (dayBills.length) {
      const ref = dayBills.find((b) => b.status === "unpaid") || dayBills[0];
      dot = `<span class="cal-dot" style="background:${STATUS_META[billStatus(ref)].color}"></span>`;
    }
    const cls = `cal-cell ${dayBills.length ? "has" : ""} ${isToday ? "today" : ""} ${isSel ? "selected" : ""}`;
    cells += `<button class="${cls}" ${dayBills.length ? `data-cal-day="${cd.getTime()}"` : ""} type="button"><span class="cal-num">${d}</span>${dot}</button>`;
  }
  el.className = "cal";
  el.innerHTML = `<div class="cal-head"><h3>${title}</h3><div class="cal-nav"><button class="icon-btn" id="calPrev" type="button" aria-label="Previous month">\u2039</button><button class="icon-btn" id="calNext" type="button" aria-label="Next month">\u203a</button></div></div>
    <div class="cal-grid">${dows}${cells}</div>
    <div class="cal-legend"><span><i style="background:#dc2626"></i>Overdue</span><span><i style="background:#f59e0b"></i>Due today</span><span><i style="background:#3b82f6"></i>Upcoming</span><span><i style="background:#16a34a"></i>Paid</span></div>`;
  $("#calPrev", el)?.addEventListener("click", () => { state.calendarMonth = new Date(year, month - 1, 1); renderCalendarScreen(); });
  $("#calNext", el)?.addEventListener("click", () => { state.calendarMonth = new Date(year, month + 1, 1); renderCalendarScreen(); });
  $$("[data-cal-day]", el).forEach((c) => c.addEventListener("click", () => onDateClick(new Date(Number(c.dataset.calDay)))));
}

function onDateClick(date) {
  state.selectedDate = startOfDay(date);
  const dayBills = state.bills.filter((b) => dueOn(b, state.selectedDate)).sort(byDue);
  renderCalendar("#calendarFull", state.calendarMonth);
  renderCalendarDay();
  if (!dayBills.length) return;
  if (dayBills.length === 1) {
    openDetailSheet(dayBills[0].id);
  } else {
    $("#calendarDay")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function renderCalendarDay() {
  const el = $("#calendarDay"); if (!el) return;
  if (!state.selectedDate) { el.innerHTML = ""; return; }
  const label = formatDisplayDate(formatDatePartsFromDate(state.selectedDate));
  const dayBills = state.bills.filter((b) => dueOn(b, state.selectedDate)).sort(byDue);
  if (!dayBills.length) {
    el.innerHTML = `<div class="day-card"><h3>${label}</h3><div class="empty-inline">Nothing due on this day.</div></div>`;
    return;
  }
  el.innerHTML = `<div class="day-card"><h3>${label}</h3><div class="list">${dayBills.map(billRow).join("")}</div></div>`;
  bindRows(el);
}

/* ===================== MORE ===================== */
function renderMore() {
  const name = firstName();
  const avatar = $("#setAvatar"); if (avatar) avatar.textContent = (name[0] || "\u00b7").toUpperCase();
  const greet = $("#setGreetTitle"); if (greet) greet.textContent = `${greeting()}, ${name}`;

  const leadMap = { 0: "On the due date", 1: "1 day before", 3: "3 days before", 7: "7 days before" };
  const rv = $("#reminderValue");
  if (rv) rv.textContent = leadMap[state.settings.reminderLeadDays] || `${state.settings.reminderLeadDays} days before`;
  if ($("#reminderLeadSelect")) $("#reminderLeadSelect").value = String(state.settings.reminderLeadDays);
  renderPushRow().catch(() => {});
  if ($("#emailReminderToggle")) $("#emailReminderToggle").checked = !!state.settings.emailReminders;

  const an = $("#accountName"); if (an) an.textContent = hasActiveSession() ? name : "Account";
  const ae = $("#accountEmail"); if (ae) ae.textContent = hasActiveSession() ? `Signed in as ${state.auth.email}` : "Not signed in.";
  const ani = $("#accountNameInput");
  if (ani && document.activeElement !== ani) ani.value = state.settings.firstName || "";

  const hs = $("#householdSub");
  if (hs) {
    const hh = state.household;
    if (hh && Array.isArray(hh.members) && hh.members.length >= 2) {
      const me = (state.auth?.email || "").toLowerCase();
      const partner = hh.members.find((m) => (m.email || "").toLowerCase() !== me) || hh.members[0];
      hs.textContent = `Connected with ${partner?.email || "your partner"}`;
    } else if ((state.sentInvites && state.sentInvites[0]) || state.lastInvite) {
      hs.textContent = "Invitation pending";
    } else {
      hs.textContent = "Invite a partner";
    }
  }

  updateBackupRow();
  updateEmailReminderHint();
}

function updateBackupRow() {
  const timeEl = $("#backupTime");
  const pill = $("#backupPill");
  const line = $("#setSyncLine");
  const ok = $("#setSyncOk");
  if (!timeEl || !pill) return;

  if (!hasSyncConnection()) {
    const localOnly = !useCloudflareSync();
    timeEl.textContent = localOnly ? "Saved on this device" : "Sign in to back up";
    pill.hidden = true;
    if (ok) ok.hidden = true;
    if (line) line.textContent = localOnly ? "Bills are saved on this device." : "Sign in to back up your bills.";
    return;
  }

  const cls = state.syncState || "idle";
  pill.hidden = false;
  pill.className = "set-pill" + (cls === "sync" ? " sync" : cls === "err" ? " err" : "");
  pill.textContent = cls === "sync" ? "Syncing\u2026" : cls === "err" ? "Issue" : "Synced";
  timeEl.textContent = state.settings.lastSyncedAt
    ? `Last synced ${formatSyncTime(state.settings.lastSyncedAt)}`
    : "Not backed up yet";
  if (ok) ok.hidden = cls !== "idle";
  if (line) line.textContent = cls === "idle"
    ? "Everything is synced and up to date."
    : cls === "sync" ? "Syncing your bills\u2026" : "Will sync when online.";
}

function formatSyncTime(ts) {
  const d = new Date(ts);
  const todayMs = startOfDay(new Date()).getTime();
  const dayMs = startOfDay(d).getTime();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (dayMs === todayMs) return `today at ${time}`;
  if (dayMs === todayMs - 86400000) return `yesterday at ${time}`;
  return `${formatDisplayDate(formatDatePartsFromDate(d))} at ${time}`;
}

function openHouseholdModal() {
  renderHousehold();
  $("#householdModal").hidden = false;
}
function closeHouseholdModal() {
  $("#householdModal").hidden = true;
  renderMore();
}
function openAccountModal() {
  const ani = $("#accountNameInput"); if (ani) ani.value = state.settings.firstName || "";
  const ae = $("#accountEmail"); if (ae) ae.textContent = hasActiveSession() ? `Signed in as ${state.auth.email}` : "Not signed in.";
  $("#accountModal").hidden = false;
}
function closeAccountModal() {
  const ani = $("#accountNameInput");
  if (ani) {
    state.settings.firstName = ani.value.trim().slice(0, 40);
    state.settings.namePrompted = true;
    saveSettings(); scheduleSync(200);
  }
  $("#accountModal").hidden = true;
  renderMore();
}
