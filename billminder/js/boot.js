/* Cleared — Start-up, view switching and event wiring.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ---------------- boot ---------------- */
function init() {
  migrateLegacyKeys();
  state.bills = readJson(STORE_KEY, []).map(normalizeBill);
  state.tombstones = pruneTombstones(readJson(TOMB_KEY, []));
  saveTombstones();
  state.dirtyBills = readJson(DIRTY_KEY, []).map(String);
  state.pendingDeletes = readJson(DELQ_KEY, []).map(String);
  // First run on this version: make sure existing local bills get pushed once.
  if (localStorage.getItem(DIRTY_KEY) === null && state.bills.length) {
    state.dirtyBills = state.bills.map((b) => String(b.clientBillId || b.id));
  }
  saveSyncQueues();
  state.settings = { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_KEY, {}) };
  state.auth = readAuth();
  // A device that's still signed in keeps its data; anything left behind by a
  // different account is cleared before it can be shown or synced.
  claimLocalData(state.auth?.userId, { adoptUnowned: true });
  state.view = "overview";
  state.billsTab = "all";
  state.billsFocus = null;
  state.billsQuery = "";
  state.billsCat = "";
  state.billsPay = "";
  state.selectedDate = null;
  state.calendarMonth = startOfDay(new Date());
  state.collapsed = {};
  state.expanded = {};
  saveSettings();

  setupNavigation();
  setupHeader();
  setupBillsTabs();
  setupBillSheet();
  setupDetailSheet();
  setupModals();
  setupSettings();
  setupAuth();
  setupInstall();
  setupModalA11y();
  setupInfoButtons();

  handleRecoveryRedirect();
  handleInviteRedirect();
  handleBillLink();
  updateAuthGate();
  render();

  bootSession();
}

async function bootSession() {
  await ensureFreshSession();
  updateAuthGate();
  if (hasSyncConnection()) {
    await restoreReminderSettings();
    await loadHousehold();
    restoreSupabase().catch(() => {});
    maybeAcceptInvite();
    maybeAskName();
  }
  openPendingBillLink();
  window.addEventListener("focus", async () => {
    await ensureFreshSession();
    if (hasSyncConnection()) runSync();
  });
  window.addEventListener("online", () => { if (hasSyncConnection()) runSync(); });
  let heroResizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(heroResizeTimer);
    heroResizeTimer = setTimeout(() => {
      const track = $("#heroTrack");
      if (track) track.scrollLeft = (state.heroIndex || 0) * track.clientWidth;
    }, 150);
  });
}

function migrateLegacyKeys() {
  for (const [now, old] of [[STORE_KEY, LEGACY.bills], [SETTINGS_KEY, LEGACY.settings], [AUTH_KEY, LEGACY.auth]]) {
    if (localStorage.getItem(now) == null && localStorage.getItem(old) != null) {
      localStorage.setItem(now, localStorage.getItem(old));
    }
  }
}

function setupNavigation() {
  $$("[data-view]").forEach((btn) => btn.addEventListener("click", () => { state.billsFocus = null; showView(btn.dataset.view); }));
}

function showView(view) {
  state.view = view;
  $$(".screen").forEach((sec) => sec.classList.toggle("is-visible", sec.id === `${view}Screen`));
  $$("[data-view]").forEach((b) => {
    const active = b.dataset.view === view;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-current", active ? "page" : "false");
  });
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function setupHeader() {
  $("#fabAdd")?.addEventListener("click", () => openBillSheet());
  $("#backupBtn")?.addEventListener("click", () => backupNow());
  $("#accountBtn")?.addEventListener("click", () => showView("more"));
}

async function backupNow() {
  const btn = $("#backupBtn");
  const badge = $("#backupBadge");
  if (!hasSyncConnection()) {
    updateSyncStatus(hasActiveSession() ? "Backup runs on the hosted app." : "Sign in to back up.", "err");
    flashBackup(btn, badge, "err");
    return;
  }
  if (btn) { btn.disabled = true; btn.classList.add("busy"); }
  updateSyncStatus("Backing up\u2026", "sync");
  await syncSupabase();
  const ok = state.syncState !== "err";
  if (btn) { btn.disabled = false; btn.classList.remove("busy"); }
  flashBackup(btn, badge, ok ? "ok" : "err");
}

function flashBackup(btn, badge, kind) {
  if (!btn || !badge) return;
  badge.hidden = false;
  badge.textContent = kind === "ok" ? "\u2713" : "!";
  badge.className = `badge-dot ${kind === "ok" ? "ok" : "err"}`;
  clearTimeout(btn._flashTimer);
  btn._flashTimer = setTimeout(() => { badge.hidden = true; }, 2200);
}

function setupBillsTabs() {
  const search = $("#billsSearch");
  search?.addEventListener("input", () => { state.billsQuery = search.value; state.billsFocus = null; renderBills(); });
  search?.addEventListener("keydown", (e) => { if (e.key === "Escape" && search.value) { e.preventDefault(); clearBillFilters(); renderBills(); } });
  const fbtn = $("#billsFilterBtn"), panel = $("#billsFilters");
  fbtn?.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    fbtn.setAttribute("aria-expanded", String(!panel.hidden));
    fbtn.classList.toggle("is-on", !panel.hidden);
  });
  $("#billsCatFilter")?.addEventListener("change", (e) => { state.billsCat = e.target.value; state.billsFocus = null; renderBills(); });
  $("#billsPayFilter")?.addEventListener("change", (e) => { state.billsPay = e.target.value; state.billsFocus = null; renderBills(); });
  $$("#billsTabs button").forEach((b) => b.addEventListener("click", () => {
    state.billsTab = b.dataset.tab;
    state.billsFocus = null;
    $$("#billsTabs button").forEach((x) => x.classList.toggle("is-selected", x === b));
    renderBills();
  }));
}
