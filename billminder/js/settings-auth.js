/* Cleared — Settings, sign-in / sign-up / sign-out, install prompt and phone notifications.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ---------------- settings ---------------- */
function setupSettings() {
  $("#reminderLeadSelect")?.addEventListener("change", (e) => {
    state.settings.reminderLeadDays = Number(e.target.value);
    saveSettings(); renderMore(); scheduleSync(200);
  });
  $("#emailReminderToggle")?.addEventListener("change", (e) => {
    state.settings.emailReminders = e.target.checked;
    saveSettings(); updateEmailReminderHint(); scheduleSync(200);
  });
  $("#overdueNudgeToggle")?.addEventListener("change", (e) => {
    state.settings.overdueNudges = e.target.checked;
    saveSettings(); scheduleSync(200);
  });
  $("#themeSelect")?.addEventListener("change", (e) => { setThemePref(e.target.value); renderThemeRow(); });
  $("#rowSyncNow")?.addEventListener("click", () => syncSupabase());
  $("#rowExport")?.addEventListener("click", exportBills);
  $("#rowImport")?.addEventListener("click", () => $("#importInput").click());
  $("#importInput")?.addEventListener("change", importBills);
  $("#rowHousehold")?.addEventListener("click", openHouseholdModal);
  $("#closeHouseholdButton")?.addEventListener("click", closeHouseholdModal);
  $("#rowAccount")?.addEventListener("click", openAccountModal);
  $("#closeAccountButton")?.addEventListener("click", closeAccountModal);
  $("#saveAccountButton")?.addEventListener("click", closeAccountModal);
  $("#rowLogout")?.addEventListener("click", () => { closeAccountModal(); signOut(); });
  $("#clearBillsButton")?.addEventListener("click", async () => {
    if (!(await uiConfirm("This removes every bill from this device and, once synced, from your account.", { title: "Clear all bills?", confirmLabel: "Clear all bills", danger: true }))) return;
    state.bills.forEach((b) => {
      addTombstone(b.clientBillId || b.id); queueDelete(b.clientBillId || b.id);
      if (b.hasDocument) deleteBillDocument(b.clientBillId);
    });
    state.bills = []; saveBills(); closeAccountModal(); render(); scheduleSync(200);
  });
  $("#accountNameInput")?.addEventListener("change", (e) => {
    state.settings.firstName = e.target.value.trim().slice(0, 40);
    state.settings.namePrompted = true;
    saveSettings(); renderMore(); scheduleSync(200);
  });

  if ($("#reminderLeadSelect")) $("#reminderLeadSelect").value = String(state.settings.reminderLeadDays);
  if ($("#emailReminderToggle")) $("#emailReminderToggle").checked = !!state.settings.emailReminders;
  if ($("#overdueNudgeToggle")) $("#overdueNudgeToggle").checked = state.settings.overdueNudges !== false;
  updateEmailReminderHint();
  renderThemeRow();
}

function renderThemeRow() {
  const pref = themePref();
  const sel = $("#themeSelect"); if (sel) sel.value = pref;
  const label = $("#themeValue"); if (label) label.textContent = { system: "Match my phone", light: "Light", dark: "Dark" }[pref];
}

function updateEmailReminderHint() {
  const hint = $("#emailReminderHint");
  if (hint) hint.textContent = state.settings.emailReminders
    ? `One email a day to ${state.auth?.email || "your account"}, listing bills coming up, due and overdue.`
    : "Turn on to get one email a day listing bills coming up, due and overdue.";
}

function exportBills() {
  const blob = new Blob([JSON.stringify({ bills: state.bills, settings: { reminderLeadDays: state.settings.reminderLeadDays, emailReminders: state.settings.emailReminders } }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `cleared-export-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function importBills(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const incoming = Array.isArray(data) ? data : data.bills || [];
    const byId = new Map(state.bills.map((b) => [b.clientBillId, b]));
    incoming.map(normalizeBill).forEach((b) => { b.updatedAt = new Date().toISOString(); byId.set(b.clientBillId, b); if (!state.dirtyBills.includes(String(b.clientBillId))) state.dirtyBills.push(String(b.clientBillId)); });
    state.bills = Array.from(byId.values());
    if (data.settings) {
      if (data.settings.reminderLeadDays != null) state.settings.reminderLeadDays = Number(data.settings.reminderLeadDays);
      if (data.settings.emailReminders != null) state.settings.emailReminders = !!data.settings.emailReminders;
      if (Array.isArray(data.settings.customCategories)) {
        const byId = new Map(customCategories().map((c) => [c.id, c]));
        data.settings.customCategories.forEach((c) => { if (c && c.id && !byId.has(c.id)) byId.set(c.id, c); });
        state.settings.customCategories = Array.from(byId.values());
      }
      saveSettings();
    }
    saveBills(); saveSyncQueues(); render(); scheduleSync();
    updateSyncStatus(`Imported ${incoming.length} bill(s).`);
  } catch (err) {
    updateSyncStatus("Import failed. Check the JSON file and try again.");
  } finally {
    event.target.value = "";
  }
}

/* ---------------- auth UI ---------------- */
function setupAuth() {
  $("#authLoginButton")?.addEventListener("click", () => authenticate("login"));
  $("#authForm")?.addEventListener("submit", (e) => { e.preventDefault(); state.signupMode ? createAccount() : authenticate("login"); });
  $("#authToggleSignup")?.addEventListener("click", toggleSignup);
  $("#authForgotButton")?.addEventListener("click", () => recoverPassword());
  const remember = $("#authRemember");
  if (remember) remember.checked = localStorage.getItem(REMEMBER_KEY) === null ? true : rememberMe();
  updateAuthStatus();
}

function toggleSignup() {
  state.signupMode = !state.signupMode;
  $("#authConfirmRow").hidden = !state.signupMode;
  $("#authPrimary").textContent = state.signupMode ? "Create account" : "Log in";
  $("#authPassword").placeholder = state.signupMode ? "At least 10 characters" : "Your password";
  $("#authHeadline").textContent = state.signupMode ? "Create your Cleared account." : "Welcome back to Cleared.";
  $("#authToggleSignup").textContent = state.signupMode ? "Have an account? Log in" : "New here? Create account";
  $("#authForgotButton").hidden = state.signupMode;
  updateAuthStatus(state.signupMode ? "Pick an email and a password to get started." : "Sign in to load your bills.");
}

function authStatusEl() { return $("#authStatus"); }
function updateAuthStatus(message) {
  const el = authStatusEl();
  if (!el) return;
  el.textContent = message || (state.auth?.email && hasActiveSession() ? `Signed in as ${state.auth.email}.` : "Sign in to load your bills.");
}

async function authenticate(mode) {
  if (!useCloudflareSync()) { updateAuthStatus("Sign in runs on the hosted Cleared app."); return; }
  const email = $("#authEmail").value.trim();
  const password = $("#authPassword").value;
  if (!email || !password) { updateAuthStatus("Enter your email and password."); return; }
  const btn = $("#authPrimary");
  btn.disabled = true;
  updateAuthStatus("Logging in\u2026");
  try {
    const response = await fetch(`/api/auth/${mode}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || "Sign in failed.");
    if (!payload?.accessToken) { updateAuthStatus(payload?.message || "Check your email to confirm your account, then log in."); return; }
    setRememberMe($("#authRemember")?.checked !== false);
    claimLocalData(payload.userId);
    state.auth = payload; saveAuth();
    $("#authPassword").value = "";
    updateAuthGate(); render();
    await restoreReminderSettings();
    await loadHousehold();
    await restoreSupabase().catch(() => {});
    maybeAcceptInvite();
    maybeAskName();
  } catch (err) {
    updateAuthStatus(err.message || "Sign in failed.");
  } finally {
    btn.disabled = false;
  }
}

async function createAccount() {
  if (!useCloudflareSync()) { updateAuthStatus("Sign up runs on the hosted Cleared app."); return; }
  const email = $("#authEmail").value.trim();
  const password = $("#authPassword").value;
  const confirm = $("#authConfirm").value;
  if (!email || password.length < 10) { updateAuthStatus("Use an email and a password of at least 10 characters."); return; }
  if (password !== confirm) { updateAuthStatus("Passwords do not match."); return; }
  const btn = $("#authPrimary");
  btn.disabled = true;
  updateAuthStatus("Creating your account\u2026");
  try {
    const response = await fetch("/api/auth/signup", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || "Sign up failed.");
    if (!payload?.accessToken) { updateAuthStatus(payload?.message || "Check your email to confirm your account, then log in."); toggleSignup(); return; }
    setRememberMe($("#authRemember")?.checked !== false);
    claimLocalData(payload.userId);
    state.auth = payload; saveAuth();
    updateAuthGate(); render();
    await syncReminderSettings().catch(() => {});
    maybeAskName();
  } catch (err) {
    updateAuthStatus(err.message || "Sign up failed.");
  } finally {
    btn.disabled = false;
  }
}

async function recoverPassword() {
  if (!useCloudflareSync()) { updateAuthStatus("Password reset runs on the hosted Cleared app."); return; }
  const email = $("#authEmail").value.trim();
  if (!email) { updateAuthStatus("Enter your email, then choose Forgot password."); return; }
  const btn = $("#authForgotButton");
  btn.disabled = true;
  updateAuthStatus("Sending a reset link\u2026");
  try {
    const response = await fetch("/api/auth/recover", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || "Reset failed.");
    updateAuthStatus(payload?.message || "Password reset email sent.");
  } catch (err) {
    updateAuthStatus(err.message || "Reset failed.");
  } finally {
    btn.disabled = false;
  }
}

function handleRecoveryRedirect() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const query = new URLSearchParams(location.search);
  const token = hash.get("access_token") || query.get("access_token") || "";
  const type = hash.get("type") || query.get("type") || "";
  if (token && type === "recovery") {
    state.recoveryToken = token;
    $("#resetPasswordModal").hidden = false;
    $("#newPasswordInput").focus();
    history.replaceState({}, document.title, location.pathname);
  }
}

function closeResetPasswordModal() {
  state.recoveryToken = "";
  $("#resetPasswordModal").hidden = true;
  $("#newPasswordInput").value = "";
  $("#confirmNewPasswordInput").value = "";
}

async function updatePassword() {
  if (!state.recoveryToken) { $("#resetPasswordStatus").textContent = "Use the reset link from your email first."; return; }
  const password = $("#newPasswordInput").value;
  const confirm = $("#confirmNewPasswordInput").value;
  if (password.length < 10) { $("#resetPasswordStatus").textContent = "Use a password of at least 10 characters."; return; }
  if (password !== confirm) { $("#resetPasswordStatus").textContent = "Passwords do not match."; return; }
  $("#saveNewPasswordButton").disabled = true;
  $("#resetPasswordStatus").textContent = "Saving\u2026";
  try {
    const response = await fetch("/api/auth/update-password", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accessToken: state.recoveryToken, password })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || "Update failed.");
    closeResetPasswordModal();
    updateAuthStatus("Password updated. Please log in.");
  } catch (err) {
    $("#resetPasswordStatus").textContent = err.message || "Update failed.";
  } finally {
    $("#saveNewPasswordButton").disabled = false;
  }
}

// Signing out on purpose: push anything unsynced, ask before discarding what
// still can't be pushed, then remove this account's data from the device.
async function signOut() {
  if (hasSyncConnection() && hasPendingChanges()) {
    await waitForSyncIdle();
    await runSync();
    await waitForSyncIdle();
  }
  const pending = state.dirtyBills.length + state.pendingDeletes.length;
  if (pending && !(await uiConfirm(`${pending === 1 ? "1 change on this device hasn't" : `${pending} changes on this device haven't`} synced yet and will be lost if you sign out now.`, { title: "Sign out anyway?", confirmLabel: "Sign out", danger: true }))) return;
  // A signed-out device shouldn't keep receiving this person's reminders.
  await disablePush({ quiet: true });
  clearLocalData();
  logout();
}

function hasPendingChanges() {
  return state.dirtyBills.length > 0 || state.pendingDeletes.length > 0;
}

async function waitForSyncIdle(timeoutMs = 10000) {
  const started = Date.now();
  while (_syncing && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Removes every bill, queue and setting this app keeps on the device (the
// session itself is handled by logout()).
function clearLocalData() {
  clearTimeout(_syncTimer);
  const keys = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key && (key.startsWith("cleared:") || key.startsWith("bill-minder:")) && key !== AUTH_KEY && key !== REMEMBER_KEY && key !== THEME_KEY) keys.push(key);
  }
  keys.forEach((key) => localStorage.removeItem(key));
  state.bills = [];
  state.tombstones = [];
  state.dirtyBills = [];
  state.pendingDeletes = [];
  state.household = null;
  state.lastInvite = null;
  state.sentInvites = [];
  state.settings = { ...DEFAULT_SETTINGS, appInstanceId: crypto.randomUUID(), syncSecret: crypto.randomUUID() };
  saveBills(); saveTombstones(); saveSyncQueues(); saveSettings();
}

// Ties the bills stored on this device to one account. Signing in as someone
// else clears them first, so one person's bills are never shown to, or synced
// into, another person's account. adoptUnowned: data from before this check
// existed is kept only when the device is still signed in (it's that user's).
function claimLocalData(userId, { adoptUnowned = false } = {}) {
  if (!userId) return;
  const owner = localStorage.getItem(OWNER_KEY);
  if (owner === userId) return;
  const hasData = state.bills.length > 0 || hasPendingChanges();
  if (owner || (hasData && !adoptUnowned)) clearLocalData();
  localStorage.setItem(OWNER_KEY, userId);
}

function logout() {
  state.auth = null;
  state.household = null;
  state.lastInvite = null;
  state.sentInvites = [];
  localStorage.removeItem(AUTH_KEY);
  localStorage.removeItem(REMEMBER_KEY);
  try { sessionStorage.removeItem(AUTH_KEY); } catch { /* ignore */ }
  updateAuthGate();
  render();
}

// "Stay signed in": when checked, the session lives in localStorage (survives
// browser restarts). When unchecked, it lives in sessionStorage and is dropped
// when the tab/window closes.
function rememberMe() { return localStorage.getItem(REMEMBER_KEY) === "1"; }

function setRememberMe(remember) {
  if (remember) localStorage.setItem(REMEMBER_KEY, "1");
  else localStorage.removeItem(REMEMBER_KEY);
}

function readAuth() {
  const fromLocal = readJson(AUTH_KEY, null);
  if (fromLocal) return fromLocal;
  try {
    const raw = sessionStorage.getItem(AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function saveAuth() {
  const value = JSON.stringify(state.auth);
  if (rememberMe()) {
    localStorage.setItem(AUTH_KEY, value);
    try { sessionStorage.removeItem(AUTH_KEY); } catch { /* ignore */ }
  } else {
    try { sessionStorage.setItem(AUTH_KEY, value); } catch { localStorage.setItem(AUTH_KEY, value); }
    localStorage.removeItem(AUTH_KEY);
  }
}

// Refresh the access token when it is missing/expired but we still hold a
// refresh token, so sessions no longer silently die after ~1 hour.
async function ensureFreshSession(force = false) {
  if (!state.auth?.refreshToken) return hasActiveSession();
  if (!force && hasActiveSession()) return true;
  if (!useCloudflareSync()) return false;
  try {
    const response = await fetch("/api/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: state.auth.refreshToken })
    });
    const payload = await response.json().catch(() => null);
    if (response.ok && payload?.accessToken) {
      state.auth = payload;
      saveAuth();
      return true;
    }
    // Only a rejected refresh token ends the session. A temporary problem
    // (server error, rate limit) keeps it, and the next sync tries again.
    if ([400, 401, 403].includes(response.status)) logout();
    return false;
  } catch {
    return false;
  }
}

function updateAuthGate() {
  // Signed in = holds a session. An access token that has expired while its
  // refresh is pending (e.g. offline) still shows the app and local bills.
  const signedIn = hasActiveSession() || Boolean(state.auth?.refreshToken);
  $("#authScreen").hidden = signedIn;
  $("#appShell").hidden = !signedIn;
  const acct = $("#accountStatus");
  if (acct) acct.textContent = accountLabel();
  updateAuthStatus();
}

/* ---------------- install ---------------- */
function setupInstall() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    const b = $("#installButton"); if (b) b.hidden = false;
  });
  $("#installButton")?.addEventListener("click", async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $("#installButton").hidden = true;
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  $("#pushButton")?.addEventListener("click", () => ($("#pushButton").dataset.state === "on" ? disablePush() : enablePush()));
  $("#pushTestButton")?.addEventListener("click", testPush);
}

/* ---------------- phone notifications (Phase 3 step 8) ---------------- */
// iPhone/iPad only allow notifications for Cleared once it's been added to
// the Home Screen and opened from there; elsewhere any modern browser works.
function pushSupport() {
  const standalone = window.matchMedia?.("(display-mode: standalone)")?.matches || navigator.standalone === true;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (ios && !standalone) return { ok: false, reason: "ios-browser" };
  if (!supported) return { ok: false, reason: "unsupported" };
  return { ok: true };
}

async function currentPushSubscription() {
  if (!("serviceWorker" in navigator)) return null;
  // serviceWorker.ready never settles if the worker failed to install, so
  // give up after a few seconds rather than leave the row half-drawn.
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((resolve) => setTimeout(() => resolve(null), 4000))]);
  return reg?.pushManager ? reg.pushManager.getSubscription() : null;
}

function urlBase64ToUint8Array(text) {
  const base64 = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64 + "===".slice((base64.length + 3) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// The row shows a short status; the explanation for the current state is
// behind the row's "i" button (registerInfo below). Errors open a dialog.
let _pushState = "off"; // on | off | denied | ios-browser | unsupported

const PUSH_STATUS = {
  on: "On for this device",
  off: "Off",
  denied: "Blocked in settings",
  "ios-browser": "Needs the Home Screen app",
  unsupported: "Not available here"
};

registerInfo("push", {
  title: "Phone notifications",
  text: () => {
    const base = "Get your daily bill reminder as a notification on this device, as well as by email. It's set separately on each phone or computer you use.";
    if (_pushState === "ios-browser") return "On iPhone, notifications only work in the Home Screen app.\n\nIn Safari, tap Share, then Add to Home Screen. Open Cleared from your Home Screen and turn notifications on here.";
    if (_pushState === "unsupported") return "This browser can't show notifications. Email reminders still work.";
    if (_pushState === "denied") return `${base}\n\nNotifications are blocked for Cleared on this device. Allow them in your phone or browser settings, then tap Turn on.`;
    if (_pushState === "on") return `${base}\n\nUse Send a test to check they arrive. Turn off stops them on this device only; email reminders carry on.`;
    return `${base}\n\nTap Turn on, then allow notifications when asked.`;
  }
});

registerInfo("overdue", {
  title: "Overdue nudges",
  text: "If a bill is still unpaid after its due date, you'll get a reminder 1 day and 7 days after it was due."
});

// note: a short, temporary status (e.g. "Test sent") in place of the usual one.
async function renderPushRow(note = "") {
  const row = $("#pushRow"), hint = $("#pushHint"), button = $("#pushButton"), test = $("#pushTestButton");
  if (!row || !hint || !button) return;
  const support = pushSupport();
  if (!hasSyncConnection()) { row.hidden = true; return; }
  row.hidden = false;
  if (!support.ok) {
    button.hidden = true; if (test) test.hidden = true;
    _pushState = support.reason === "ios-browser" ? "ios-browser" : "unsupported";
    hint.textContent = PUSH_STATUS[_pushState];
    return;
  }
  if (!button.dataset.state) { button.hidden = false; button.textContent = "Turn on"; }
  const sub = await currentPushSubscription().catch(() => null);
  const on = Boolean(sub) && Notification.permission === "granted";
  button.hidden = false;
  button.textContent = on ? "Turn off" : "Turn on";
  button.dataset.state = on ? "on" : "off";
  if (test) test.hidden = !on;
  _pushState = on ? "on" : Notification.permission === "denied" ? "denied" : "off";
  hint.textContent = note || PUSH_STATUS[_pushState];
}

// Problems get a dialog (they need explaining); the row goes back to its status.
async function pushProblem(message) {
  await renderPushRow();
  await uiAlert(message, { title: "Phone notifications" });
}

async function enablePush() {
  // Ask first, straight from the tap: iPhone only allows the prompt then.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    if (permission === "denied") { await pushProblem("Notifications are blocked for Cleared on this device. Allow them in your phone or browser settings, then tap Turn on."); return; }
    renderPushRow(); return;
  }
  try {
    const keyResponse = await cloudflareSyncRequest("/api/push");
    const keyPayload = await keyResponse.json().catch(() => null);
    if (!keyResponse.ok || !keyPayload?.publicKey) throw new Error(keyPayload?.error || "Notifications aren't available right now.");
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    const sub = existing || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(keyPayload.publicKey) });
    const saved = await cloudflareSyncRequest("/api/push", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON() }) });
    if (!saved.ok) { const p = await saved.json().catch(() => null); throw new Error(p?.error || "Could not turn on notifications."); }
    renderPushRow();
  } catch (err) {
    pushProblem(err.message || "Could not turn on notifications.");
  }
}

// Turns notifications off for this device (also used when signing out).
async function disablePush({ quiet = false } = {}) {
  try {
    const sub = await currentPushSubscription();
    if (sub) {
      if (hasActiveSession()) {
        await cloudflareSyncRequest("/api/push", { method: "DELETE", body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
      }
      await sub.unsubscribe().catch(() => {});
    }
    if (!quiet) renderPushRow();
  } catch {
    if (!quiet) renderPushRow();
  }
}

async function testPush() {
  const sub = await currentPushSubscription().catch(() => null);
  if (!sub) { renderPushRow(); return; }
  const response = await cloudflareSyncRequest("/api/push?test=1", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) });
  const payload = await response.json().catch(() => null);
  if (response.ok) renderPushRow("Test sent");
  else pushProblem(payload?.error || "Could not send a test.");
}
