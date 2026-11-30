/* Cleared — Storage keys, categories, payment methods, default settings, app state, DOM helpers.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

const STORE_KEY = "cleared:bills";
const SETTINGS_KEY = "cleared:settings";
const AUTH_KEY = "cleared:auth";
const TOMB_KEY = "cleared:tombstones";
const DIRTY_KEY = "cleared:dirty";
const DELQ_KEY = "cleared:delqueue";
const REMEMBER_KEY = "cleared:remember";
const OWNER_KEY = "cleared:owner"; // user id the local bills on this device belong to
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const LEGACY = { bills: "bill-minder:bills", settings: "bill-minder:settings", auth: "bill-minder:auth" };

const CURRENCY = "AUD";

const CATEGORIES = {
  utilities:       { label: "Utility - Electricity", color: "#f59e0b", glyph: "\u26A1" },
  utilities_water: { label: "Utility - Water",       color: "#06b6d4", glyph: "\uD83D\uDCA7" },
  utilities_gas:   { label: "Utility - Gas",         color: "#f97316", glyph: "\uD83D\uDD25" },
  telecom:       { label: "Telecom",       color: "#0ea5e9", glyph: "\uD83D\uDCF6" },
  insurance:     { label: "Insurance",     color: "#6366f1", glyph: "\uD83D\uDEE1\uFE0F" },
  subscriptions: { label: "Subscriptions", color: "#8b5cf6", glyph: "\u25B6\uFE0F" },
  housing:       { label: "Housing",       color: "#10b981", glyph: "\uD83C\uDFE0" },
  health:        { label: "Health",        color: "#f43f5e", glyph: "\u2795" },
  other:         { label: "Other",         color: "#64748b", glyph: "\u2022" }
};
const CATEGORY_ORDER = ["utilities", "utilities_water", "utilities_gas", "telecom", "insurance", "subscriptions", "housing", "health", "other"];
const CUSTOM_CAT_COLORS = ["#0891b2", "#db2777", "#65a30d", "#ca8a04", "#7c3aed", "#dc2626", "#2563eb", "#0d9488"];

function customCategories() { return Array.isArray(state.settings?.customCategories) ? state.settings.customCategories : []; }
function isValidCategory(id) { return !!CATEGORIES[id] || customCategories().some((c) => c.id === id); }
function catMeta(id) {
  if (CATEGORIES[id]) return CATEGORIES[id];
  const c = customCategories().find((x) => x.id === id);
  return c ? { label: c.label, color: c.color || "#64748b", glyph: c.glyph || "\u2022" } : CATEGORIES.other;
}
function categoryIds() { return [...CATEGORY_ORDER.filter((c) => c !== "other"), ...customCategories().map((c) => c.id), "other"]; }
function addCustomCategory(label) {
  const name = String(label || "").trim().slice(0, 30);
  if (!name) return null;
  const existing = [...Object.values(CATEGORIES), ...customCategories()].find((c) => c.label.toLowerCase() === name.toLowerCase());
  if (existing) { const hit = customCategories().find((c) => c.label.toLowerCase() === name.toLowerCase()); return hit ? hit.id : Object.keys(CATEGORIES).find((k) => CATEGORIES[k].label.toLowerCase() === name.toLowerCase()); }
  const list = customCategories();
  const id = "custom_" + crypto.randomUUID().slice(0, 8);
  const color = CUSTOM_CAT_COLORS[list.length % CUSTOM_CAT_COLORS.length];
  list.push({ id, label: name, color, glyph: "\u2022" });
  state.settings.customCategories = list;
  saveSettings();
  scheduleSync(200);
  return id;
}

const RECURRENCE = {
  once:        { label: "One-off",     months: 0 },
  weekly:      { label: "Weekly",      months: 0, days: 7 },
  fortnightly: { label: "Fortnightly", months: 0, days: 14 },
  monthly:     { label: "Monthly",     months: 1 },
  quarterly:   { label: "Quarterly",   months: 3 },
  yearly:      { label: "Yearly",      months: 12 }
};

// How a bill gets paid (Phase 2). "auto" methods take the money without the
// user doing anything, so those bills aren't "you need to pay" items.
const PAYMENT_METHODS = {
  direct_debit:  { label: "Direct debit",     auto: true },
  payto:         { label: "PayTo",            auto: true },
  card_auto:     { label: "Card auto-charge", auto: true },
  bpay:          { label: "BPAY" },
  card_online:   { label: "Card or online" },
  bank_transfer: { label: "Bank transfer" },
  other:         { label: "Other" },
  unknown:       { label: "Unknown" }
};

function isAutomatic(bill) { return Boolean(PAYMENT_METHODS[bill.paymentMethod]?.auto); }
// Unpaid, automatic, and the debit hasn't been reported as failed.
function autoPending(bill) { return bill.status === "unpaid" && isAutomatic(bill) && !bill.debitMissed; }
// Unpaid and needs the user to pay it (manual methods, or a failed debit).
function needsAction(bill) { return bill.status === "unpaid" && !autoPending(bill); }
// An automatic bill whose debit date has arrived: ask "Did $X come out?".
function awaitingConfirmation(bill) {
  return autoPending(bill) && dateFromInput(bill.dueDate) <= startOfDay(new Date());
}

function optionalAmount(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

// The amount every total uses: for an unpaid bill, the amount due now when one
// has been entered (e.g. $5.10 after a credit), otherwise the statement amount;
// for a paid bill, what was actually paid when recorded.
function billAmount(bill) {
  const override = bill.status === "paid" ? optionalAmount(bill.amountPaid) : optionalAmount(bill.amountDueNow);
  return override ?? (Number(bill.amount) || 0);
}

// Future occurrences of a recurring bill: the average statement amount of its
// last (up to) 3 cycles, so variable bills like energy aren't forecast at
// whatever the latest bill happened to be.
function projectedAmount(bill) {
  const recent = seriesMembers(bill)
    .slice()
    .sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate)))
    .slice(0, 3)
    .map((b) => Number(b.amount) || 0);
  if (!recent.length) return Number(bill.amount) || 0;
  return recent.reduce((t, n) => t + n, 0) / recent.length;
}

function cleanBillerCode(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 3 && digits.length <= 10 ? digits : "";
}

// Nickname plus at most the last 4 digits, e.g. "CBA Everyday ••4417". A full
// card or account number is never kept (bills.js and the database check too).
function maskAccountLabel(value) {
  let label = String(value || "").trim().slice(0, 40);
  if (!label) return "";
  const digits = label.replace(/\D/g, "");
  if (digits.length > 4) {
    label = label.replace(/\d/g, "").replace(/[\s\-\/.\u2022*]+$/, "").replace(/\s{2,}/g, " ").trim();
    label = `${label} \u2022\u2022${digits.slice(-4)}`.trim();
  }
  return label;
}

function cleanPayUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 500) return "";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

// Suggests a payment method from words already in the bill's notes (the
// scanner writes things like "Direct debit on 7 Dec"). Only a suggestion:
// the user confirms it, nothing is set silently.
function suggestPaymentMethod(bill) {
  if (!bill || (bill.paymentMethod && bill.paymentMethod !== "unknown")) return null;
  const text = `${bill.notes || ""} ${bill.paymentNotes || ""}`;
  if (/\bpay\s?to\b/i.test(text)) return "payto";
  if (/direct[\s-]?debit|auto(matic(ally)?)?[\s-]?debit|will be debited/i.test(text)) return "direct_debit";
  if (/(charged|billed)\s+(automatically\s+)?to\s+your\s+(credit\s+|debit\s+)?card|auto[\s-]?(renew|charge)/i.test(text)) return "card_auto";
  if (/\bbpay\b|biller\s+code/i.test(text) || bill.billerCode) return "bpay";
  return null;
}

function paidByLabel(value) {
  if (!value) return "";
  if (value === "either") return "Either";
  if (value === state.auth?.userId) return firstName() || "You";
  const member = (state.household?.members || []).find((m) => m.userId === value);
  return member ? String(member.email || "").split("@")[0] || "Partner" : "";
}

const DEFAULT_SETTINGS = {
  reminderLeadDays: 3,
  emailReminders: true, // everyone with an account gets reminders unless they turn them off
  overdueNudges: true,
  firstName: "",
  namePrompted: false,
  customCategories: [],
  lastSyncedAt: 0,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Australia/Melbourne",
  appInstanceId: crypto.randomUUID(),
  syncSecret: crypto.randomUUID()
};

const state = {
  bills: [],
  tombstones: [],
  dirtyBills: [],
  pendingDeletes: [],
  household: null,
  inviteToken: "",
  settings: {},
  auth: null,
  view: "dashboard",
  filter: "unpaid",
  calendarMonth: startOfDay(new Date()),
  currentPdfFile: null,
  editingBillId: null,
  paidBillId: null,
  deleteBillId: null,
  deleteSeriesId: null,
  deleteMode: "single",
  rescheduleBillId: null,
  detailBillId: null,
  docViewerBillId: null,
  recoveryToken: "",
  deferredInstallPrompt: null,
  heroIndex: 0
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
