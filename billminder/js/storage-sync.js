/* Cleared — Local storage, scanned documents and the sync engine.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ---------------- storage ---------------- */
function readJson(key, fallback) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch { return fallback; }
}
function saveBills() { localStorage.setItem(STORE_KEY, JSON.stringify(state.bills)); }
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); }

/* ============ scanned document storage (Supabase Storage) ============ */
// Keeps a copy of the uploaded bill scan in a private Supabase Storage
// bucket via functions/api/documents.js, so it's viewable from any device or
// household member while the bill is unpaid, and deleted the moment it's
// marked paid. Requires the hosted Cloudflare backend (same as AI extract) —
// there is no local/offline fallback for document storage.

async function saveBillDocument(clientBillId, file) {
  if (!clientBillId || !file || !useCloudflareSync()) return false;
  try {
    const formData = new FormData();
    formData.append("file", file, file.name || "document");
    formData.append("clientBillId", clientBillId);
    formData.append("appInstanceId", state.settings.appInstanceId || "");
    formData.append("syncSecret", state.settings.syncSecret || "");
    const response = await cloudflareFileRequest("/api/documents", { method: "POST", body: formData });
    return response.ok;
  } catch {
    return false;
  }
}

// Returns a short-lived signed URL for viewing the document, or null if it
// isn't available (not stored, already deleted, or this device/session can't
// reach it).
// Downloads a bill's stored scan through Cleared's own server (see
// functions/api/documents.js, raw=1), so the viewer can show it from a local
// copy. Returns { blob } or { error: "missing" | "failed" | "offline" }.
async function getBillDocument(clientBillId) {
  if (!clientBillId || !useCloudflareSync()) return { error: "offline" };
  try {
    const params = new URLSearchParams({ clientBillId, raw: "1" });
    const response = await cloudflareFileRequest(`/api/documents?${params.toString()}`);
    if (response.status === 404) return { error: "missing" };
    if (!response.ok) return { error: "failed" };
    return { blob: await response.blob() };
  } catch {
    return { error: navigator.onLine === false ? "offline" : "failed" };
  }
}

async function deleteBillDocument(clientBillId) {
  if (!clientBillId || !useCloudflareSync()) return;
  try {
    await cloudflareFileRequest("/api/documents", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientBillId,
        appInstanceId: state.settings.appInstanceId || "",
        syncSecret: state.settings.syncSecret || ""
      })
    });
  } catch {
    // Best-effort: if this fails (e.g. offline), the server also purges any
    // document for a bill it receives marked as paid — see bills.js.
  }
}

/* ---------------- sync ---------------- */
function useCloudflareSync() {
  return location.protocol.startsWith("http") && !["localhost", "127.0.0.1", "::1"].includes(location.hostname);
}
function hasActiveSession() {
  if (!state.auth?.accessToken) return false;
  if (!state.auth.expiresAt) return true;
  return Number(state.auth.expiresAt) > Date.now() + 30000;
}
function hasSyncConnection() { return useCloudflareSync() && hasActiveSession(); }

async function cloudflareSyncRequest(path, options = {}) {
  const send = () => fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "x-sync-secret": state.settings.syncSecret,
      ...(state.auth?.accessToken ? { Authorization: `Bearer ${state.auth.accessToken}` } : {}),
      ...(options.headers || {})
    }
  });

  let response = await send();
  if (response.status === 401 && state.auth?.refreshToken) {
    const refreshed = await ensureFreshSession(true);
    if (refreshed) response = await send();
  }
  return response;
}

// Same auth/retry behaviour as cloudflareSyncRequest, but doesn't force a
// Content-Type — needed for document uploads, which send FormData and must
// let the browser set its own multipart boundary.
async function cloudflareFileRequest(path, options = {}) {
  const send = () => fetch(path, {
    ...options,
    headers: {
      ...(state.auth?.accessToken ? { Authorization: `Bearer ${state.auth.accessToken}` } : {}),
      ...(options.headers || {})
    }
  });

  let response = await send();
  if (response.status === 401 && state.auth?.refreshToken) {
    const refreshed = await ensureFreshSession(true);
    if (refreshed) response = await send();
  }
  return response;
}

/* ---- sync engine: single-flight, debounced, retrying ---- */
let _syncing = false;
let _syncAgain = false;
let _syncTimer = null;

function saveSyncQueues() {
  localStorage.setItem(DIRTY_KEY, JSON.stringify(state.dirtyBills));
  localStorage.setItem(DELQ_KEY, JSON.stringify(state.pendingDeletes));
}

// Mark a bill as locally changed so the next sync pushes just that bill
// (pushing only changed rows is what stops a partner's edits being clobbered).
function markBillDirty(bill) {
  if (bill) {
    bill.updatedAt = new Date().toISOString();
    const id = String(bill.clientBillId || bill.id);
    if (!state.dirtyBills.includes(id)) state.dirtyBills.push(id);
  }
  saveBills();
  saveSyncQueues();
}

function queueDelete(clientBillId) {
  const id = String(clientBillId);
  if (!state.pendingDeletes.includes(id)) state.pendingDeletes.push(id);
  state.dirtyBills = state.dirtyBills.filter((x) => x !== id);
  saveSyncQueues();
}

// Debounced trigger used after local edits.
function scheduleSync(delay = 700) {
  if (!useCloudflareSync()) { updateSyncStatus("Saved on this device", "off"); return; }
  if (!hasActiveSession()) { updateSyncStatus("Sign in to back up", "off"); return; }
  clearTimeout(_syncTimer);
  _syncTimer = setTimeout(() => runSync(), delay);
}

// The one place that talks to the cloud. Only one runs at a time; overlapping
// requests coalesce into a single follow-up run.
async function runSync() {
  if (!hasSyncConnection()) return;
  if (_syncing) { _syncAgain = true; return; }
  _syncing = true;
  clearTimeout(_syncTimer);
  updateSyncStatus("Syncing\u2026", "sync");
  try {
    await ensureFreshSession();

    if (state.pendingDeletes.length) {
      const ids = state.pendingDeletes.slice();
      const res = await cloudflareSyncRequest("/api/bills", {
        method: "DELETE",
        body: JSON.stringify({ appInstanceId: state.settings.appInstanceId, clientBillIds: ids })
      });
      if (!res.ok) throw new Error(await res.text());
      state.pendingDeletes = state.pendingDeletes.filter((id) => !ids.includes(id));
      state.tombstones = state.tombstones.filter((t) => !ids.includes(t.clientBillId));
      saveTombstones();
      saveSyncQueues();
    }

    if (state.dirtyBills.length) {
      const ids = new Set(state.dirtyBills.map(String));
      const dirty = state.bills.filter((b) => ids.has(String(b.clientBillId || b.id)));
      if (dirty.length) {
        const res = await cloudflareSyncRequest("/api/bills", {
          method: "POST",
          body: JSON.stringify({ appInstanceId: state.settings.appInstanceId, bills: dirty })
        });
        if (!res.ok) throw new Error(await res.text());
        const pushed = await res.json().catch(() => null);
        // The server refused bills that were deleted elsewhere: drop our copies.
        applyRemoteDeletions(pushed?.deleted);
      }
      state.dirtyBills = [];
      saveSyncQueues();
    }

    await syncReminderSettings();

    const remote = await fetchRemoteBills();
    const remoteSettings = await fetchRemoteSettings();
    if (remoteSettings) applyRemoteSettings(remoteSettings);
    applyRemoteDeletions(remote.deleted);
    state.bills = mergeBills(state.bills, remote.bills.map(normalizeBill), remote);
    state.settings.lastSyncedAt = Date.now();
    saveBills(); saveSettings();
    render();
    updateSyncStatus("All data synced", "idle");
    openPendingBillLink({ afterSync: true });
  } catch (err) {
    updateSyncStatus("Will sync when online", "err");
  } finally {
    _syncing = false;
    if (_syncAgain) { _syncAgain = false; scheduleSync(200); }
  }
}

// Public wrappers kept so existing call sites keep working.
async function syncSupabase() { await runSync(); }
async function restoreSupabase() { await runSync(); }
function pushBillsQuietly() { scheduleSync(); }

// Returns { bills, deleted, complete }: the account's bills, the ids of bills
// deleted on other devices or by a household partner, and whether the list is
// the full set (only then may missing bills be treated as gone).
async function fetchRemoteBills() {
  const response = await cloudflareSyncRequest("/api/bills?includeDeleted=1");
  if (!response.ok) throw new Error(await response.text());
  const payload = await response.json();
  return {
    bills: payload.bills || [],
    deleted: Array.isArray(payload.deleted) ? payload.deleted.map(String) : [],
    complete: payload.complete === true
  };
}

// A deletion made elsewhere wins over this device's copy, including any
// unsynced edit to it.
function applyRemoteDeletions(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  const gone = new Set(ids.map(String));
  const before = state.bills.length;
  state.bills = state.bills.filter((b) => !gone.has(String(b.clientBillId || b.id)));
  state.dirtyBills = state.dirtyBills.filter((id) => !gone.has(String(id)));
  if (state.bills.length !== before) saveBills();
  saveSyncQueues();
}

async function syncReminderSettings() {
  if (!hasSyncConnection()) return;
  state.settings.timezone = getBrowserTimezone();
  const response = await cloudflareSyncRequest("/api/settings", {
    method: "POST",
    body: JSON.stringify({
      email: state.auth?.email || "",
      reminderLeadDays: state.settings.reminderLeadDays,
      emailReminders: state.settings.emailReminders,
      overdueNudges: state.settings.overdueNudges !== false,
      firstName: state.settings.firstName || "",
      customCategories: customCategories(),
      timezone: state.settings.timezone
    })
  });
  if (!response.ok) throw new Error(await response.text());
}

async function syncReminderSettingsQuietly() {
  try { await syncReminderSettings(); } catch (err) { /* retried on next change */ }
}

async function fetchRemoteSettings() {
  if (!hasSyncConnection()) return null;
  const response = await cloudflareSyncRequest("/api/settings");
  if (!response.ok) throw new Error(await response.text());
  const payload = await response.json();
  return payload.settings || null;
}

async function restoreReminderSettings() {
  try {
    const remote = await fetchRemoteSettings();
    if (remote) { applyRemoteSettings(remote); saveSettings(); updateEmailReminderHint(); return; }
    await syncReminderSettings();
  } catch (err) { /* will sync later */ }
}

function applyRemoteSettings(settings) {
  if (!settings) return;
  state.settings.reminderLeadDays = Number(settings.reminderLeadDays ?? state.settings.reminderLeadDays);
  state.settings.emailReminders = Boolean(settings.emailReminders);
  if (typeof settings.overdueNudges === "boolean") state.settings.overdueNudges = settings.overdueNudges;
  if (typeof settings.firstName === "string" && settings.firstName.trim()) {
    state.settings.firstName = settings.firstName.trim();
    state.settings.namePrompted = true;
  }
  state.settings.timezone = settings.timezone || state.settings.timezone || getBrowserTimezone();
  if (Array.isArray(settings.customCategories)) {
    const byId = new Map(customCategories().map((c) => [c.id, c]));
    settings.customCategories.forEach((c) => { if (c && c.id && !byId.has(c.id)) byId.set(c.id, c); });
    state.settings.customCategories = Array.from(byId.values());
  }
  if ($("#reminderLeadSelect")) $("#reminderLeadSelect").value = String(state.settings.reminderLeadDays);
  if ($("#emailReminderToggle")) $("#emailReminderToggle").checked = state.settings.emailReminders;
  if ($("#overdueNudgeToggle")) $("#overdueNudgeToggle").checked = state.settings.overdueNudges !== false;
  updateEmailReminderHint();
}

function mergeBills(localBills, remoteBills, remoteInfo = {}) {
  const dead = tombstonedIds();
  const remoteDeleted = new Set((remoteInfo.deleted || []).map(String));
  const remoteKeys = new Set(remoteBills.map((b) => String(b.clientBillId || b.id)));
  const dirty = new Set(state.dirtyBills.map(String));
  const byKey = new Map(); // key -> { bill, fromLocal }

  const put = (bill, fromLocal) => {
    const key = String(bill.clientBillId || bill.id);
    if (dead.has(key)) return; // deleted on this device; don't resurrect
    if (remoteDeleted.has(key)) return; // deleted on another device or by a partner
    const norm = normalizeBill(bill);
    const cur = byKey.get(key);
    if (!cur) { byKey.set(key, { bill: norm, fromLocal }); return; }
    // An unsynced local edit always wins over the remote copy.
    const curDirtyLocal = cur.fromLocal && dirty.has(key);
    const newDirtyLocal = fromLocal && dirty.has(key);
    if (newDirtyLocal && !curDirtyLocal) { byKey.set(key, { bill: norm, fromLocal }); return; }
    if (curDirtyLocal && !newDirtyLocal) return;
    // Otherwise the most recently updated copy wins.
    if (new Date(norm.updatedAt || 0) >= new Date(cur.bill.updatedAt || 0)) byKey.set(key, { bill: norm, fromLocal });
  };

  remoteBills.forEach((b) => put(b, false));
  localBills.forEach((b) => {
    const key = String(b.clientBillId || b.id);
    // Gone from the server: this copy synced before (it has a remoteId), has no
    // unsynced edit, and the server's list is complete — so it was deleted
    // elsewhere or is no longer shared with this account (e.g. after leaving a
    // household). Drop it rather than keep a ghost.
    if (remoteInfo.complete && b.remoteId && !dirty.has(key) && !remoteKeys.has(key)) return;
    put(b, true);
  });
  return Array.from(byKey.values()).map((e) => e.bill);
}

function updateSyncStatus(message, statusClass) {
  const el = $("#syncStatus");
  if (el) el.textContent = message;
  if (statusClass) state.syncState = statusClass;
  updateSyncChip(message, statusClass);
  if (state.view === "more") updateBackupRow();
}

function updateSyncChip(message, statusClass) {
  const chip = $("#syncChip");
  if (!chip) return;
  const cls = statusClass || (hasSyncConnection() ? "idle" : "off");
  chip.className = `sync-chip ${cls}`;
  $("#syncChipText").textContent = hasSyncConnection()
    ? (cls === "sync" ? "Syncing\u2026" : cls === "err" ? "Sync issue" : "All data synced")
    : "Local only";
  $("#syncChipSub").textContent = hasSyncConnection() ? (message && cls === "idle" ? "Just now" : "") : "Sign in to back up";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// Known billers — recognising these gives an exact name AND the right category,
// which is what lets most statements skip the AI step entirely.
const BILLER_DICTIONARY = [
  { rx: /\bAGL\b/i, name: "AGL", cat: "utilities" },
  { rx: /origin energy/i, name: "Origin Energy", cat: "utilities" },
  { rx: /energy ?australia/i, name: "EnergyAustralia", cat: "utilities" },
  { rx: /\bred energy\b/i, name: "Red Energy", cat: "utilities" },
  { rx: /\balinta\b/i, name: "Alinta Energy", cat: "utilities" },
  { rx: /momentum energy/i, name: "Momentum Energy", cat: "utilities" },
  { rx: /powershop/i, name: "Powershop", cat: "utilities" },
  { rx: /simply energy/i, name: "Simply Energy", cat: "utilities" },
  { rx: /\bjemena\b/i, name: "Jemena", cat: "utilities_gas" },
  { rx: /australian gas networks|\bAGN\b/i, name: "Australian Gas Networks", cat: "utilities_gas" },
  { rx: /sydney water/i, name: "Sydney Water", cat: "utilities_water" },
  { rx: /yarra valley water/i, name: "Yarra Valley Water", cat: "utilities_water" },
  { rx: /south east water/i, name: "South East Water", cat: "utilities_water" },
  { rx: /greater western water|city west water/i, name: "Greater Western Water", cat: "utilities_water" },
  { rx: /\bunitywater\b/i, name: "Unitywater", cat: "utilities_water" },
  { rx: /\bsa water\b/i, name: "SA Water", cat: "utilities_water" },
  { rx: /telstra/i, name: "Telstra", cat: "telecom" },
  { rx: /optus/i, name: "Optus", cat: "telecom" },
  { rx: /vodafone/i, name: "Vodafone", cat: "telecom" },
  { rx: /\bTPG\b/i, name: "TPG", cat: "telecom" },
  { rx: /aussie ?broadband/i, name: "Aussie Broadband", cat: "telecom" },
  { rx: /\biinet\b/i, name: "iiNet", cat: "telecom" },
  { rx: /\bbelong\b/i, name: "Belong", cat: "telecom" },
  { rx: /\bdodo\b/i, name: "Dodo", cat: "telecom" },
  { rx: /amaysim/i, name: "amaysim", cat: "telecom" },
  { rx: /netflix/i, name: "Netflix", cat: "subscriptions" },
  { rx: /spotify/i, name: "Spotify", cat: "subscriptions" },
  { rx: /disney ?\+|disneyplus/i, name: "Disney+", cat: "subscriptions" },
  { rx: /\bstan\b/i, name: "Stan", cat: "subscriptions" },
  { rx: /amazon prime|prime video/i, name: "Amazon Prime", cat: "subscriptions" },
  { rx: /youtube premium/i, name: "YouTube Premium", cat: "subscriptions" },
  { rx: /apple\.com\/bill|apple music|icloud/i, name: "Apple", cat: "subscriptions" },
  { rx: /\bbinge\b/i, name: "Binge", cat: "subscriptions" },
  { rx: /\bkayo\b/i, name: "Kayo Sports", cat: "subscriptions" },
  { rx: /audible/i, name: "Audible", cat: "subscriptions" },
  { rx: /\bfoxtel\b/i, name: "Foxtel", cat: "subscriptions" },
  { rx: /microsoft 365|office 365/i, name: "Microsoft 365", cat: "subscriptions" },
  { rx: /\badobe\b/i, name: "Adobe", cat: "subscriptions" },
  { rx: /\bnib\b/i, name: "nib", cat: "insurance" },
  { rx: /\bbupa\b/i, name: "Bupa", cat: "insurance" },
  { rx: /medibank/i, name: "Medibank", cat: "insurance" },
  { rx: /\bahm\b/i, name: "ahm", cat: "insurance" },
  { rx: /\bnrma\b/i, name: "NRMA", cat: "insurance" },
  { rx: /\baami\b/i, name: "AAMI", cat: "insurance" },
  { rx: /\bracv\b/i, name: "RACV", cat: "insurance" },
  { rx: /\bracq\b/i, name: "RACQ", cat: "insurance" },
  { rx: /budget direct/i, name: "Budget Direct", cat: "insurance" },
  { rx: /allianz/i, name: "Allianz", cat: "insurance" },
  { rx: /\bqbe\b/i, name: "QBE", cat: "insurance" },
  { rx: /\bhcf\b/i, name: "HCF", cat: "insurance" },
  { rx: /rates notice|city council|shire council/i, name: "Council Rates", cat: "housing" },
  { rx: /strata|owners corporation|body corporate/i, name: "Strata", cat: "housing" }
];

const CATEGORY_KEYWORDS = [
  { cat: "utilities_water", rx: /\b(water usage|water charges|water account|sewerage|drainage|kilolitre|\bkL\b)/i },
  { cat: "utilities_gas", rx: /\b(natural gas|gas usage|gas charges|gas supply|megajoule|\bMJ\b)/i },
  { cat: "utilities", rx: /\b(electricity|\bkWh\b|kilowatt|energy charges|usage charges|peak usage|solar feed)/i },
  { cat: "telecom", rx: /\b(broadband|\bnbn\b|data allowance|mobile plan|sim card|internet plan)/i },
  { cat: "insurance", rx: /\b(premium|policy number|policy period|sum insured|excess|cover note)/i },
  { cat: "subscriptions", rx: /\b(subscription|monthly plan|renews on|membership)/i },
  { cat: "housing", rx: /\b(rent|mortgage|strata|body corporate|rates notice)/i },
  { cat: "health", rx: /\b(medical|dental|pharmacy|clinic|hospital)/i }
];

function inferCategory(normalized) {
  const hit = CATEGORY_KEYWORDS.find((k) => k.rx.test(normalized));
  return hit ? hit.cat : "";
}

function findBillerSmart(normalized) {
  const known = BILLER_DICTIONARY.find((b) => b.rx.test(normalized));
  return known ? { category: known.cat, known: true } : { category: "", known: false };
}

function formatDateParts(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
