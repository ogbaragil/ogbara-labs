/* Cleared — Household / partner sharing.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ---------------- household / partner sharing ---------------- */
function handleInviteRedirect() {
  const params = new URLSearchParams(location.search);
  const token = params.get("invite");
  if (token) {
    state.inviteToken = token;
    const url = new URL(location.href);
    url.searchParams.delete("invite");
    history.replaceState({}, document.title, url.pathname + url.search + url.hash);
  }
}

async function loadHousehold() {
  if (!hasSyncConnection()) { state.household = null; return; }
  try {
    const response = await cloudflareSyncRequest("/api/household");
    if (!response.ok) return;
    const payload = await response.json();
    state.household = payload.household || null;
    state.sentInvites = payload.sentInvites || [];
    renderHousehold();
    if (state.view === "more") renderMore();
  } catch { /* ignore */ }
}

// Links in reminder emails look like /?bill=<client bill id>. The id is held
// until the user is signed in and the bill has synced, then its detail opens.
function handleBillLink() {
  const params = new URLSearchParams(location.search);
  const id = params.get("bill");
  if (!id) return;
  state.pendingBillLink = id.slice(0, 100);
  const url = new URL(location.href);
  url.searchParams.delete("bill");
  history.replaceState({}, document.title, url.pathname + url.search + url.hash);
}

// afterSync: the bill list is now current, so a link to a bill that isn't
// there (deleted, or not this account's) is dropped instead of waiting.
function openPendingBillLink({ afterSync = false } = {}) {
  const id = state.pendingBillLink;
  if (!id || !hasActiveSession()) return;
  const bill = state.bills.find((b) => b.clientBillId === id || b.id === id);
  if (bill) {
    state.pendingBillLink = null;
    openDetailSheet(bill.id);
  } else if (afterSync) {
    state.pendingBillLink = null;
  }
}

function maybeAcceptInvite() {
  if (state.inviteToken && hasActiveSession()) promptAcceptInvite();
}

async function promptAcceptInvite() {
  const token = state.inviteToken;
  if (!token) return;
  const go = await uiConfirm("You'll both see and edit the same bills, and your existing bills will be added to the shared household.", { title: "Share bills with your partner?", confirmLabel: "Accept invitation", cancelLabel: "Not now" });
  if (!go) { state.inviteToken = ""; return; }
  acceptInvite(token);
}

async function acceptInvite(token) {
  if (!hasSyncConnection()) { await uiAlert("Sign in first, then open the invite link again.", { title: "Sign in to accept" }); return; }
  try {
    const response = await cloudflareSyncRequest("/api/household/accept", { method: "POST", body: JSON.stringify({ token }) });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || "Could not accept the invitation.");
    state.inviteToken = "";
    state.household = payload.household || null;
    await restoreSupabase().catch(() => {});
    showView("more");
    await uiAlert("Bills are now shared with your partner.", { title: "You're linked" });
  } catch (err) {
    state.inviteToken = "";
    await uiAlert(err.message || "Could not accept the invitation.", { title: "Couldn't accept the invitation" });
  }
}

async function sendHouseholdInvite() {
  const email = ($("#inviteEmailInput")?.value || "").trim();
  const status = $("#householdStatus");
  if (!email) { if (status) status.textContent = "Enter your partner's email."; return; }
  const btn = $("#sendInviteButton");
  if (btn) btn.disabled = true;
  if (status) status.textContent = "Creating invitation\u2026";
  try {
    const response = await cloudflareSyncRequest("/api/household/invite", { method: "POST", body: JSON.stringify({ email, sendEmail: true }) });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || "Could not create the invitation.");
    state.lastInvite = { email: payload.email, link: payload.link, emailQueued: payload.emailQueued === true };
    await loadHousehold();
    renderHousehold();
    renderMore();
  } catch (err) {
    if (status) status.textContent = err.message || "Could not create the invitation.";
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function leaveHousehold() {
  if (!(await uiConfirm("Bills you added return to your account; the rest stay with your partner.", { title: "Leave the shared household?", confirmLabel: "Leave household", danger: true }))) return;
  try {
    const response = await cloudflareSyncRequest("/api/household", { method: "DELETE", body: JSON.stringify({}) });
    if (!response.ok) { const p = await response.json().catch(() => null); throw new Error(p?.error || "Could not leave the household."); }
    state.household = null; state.lastInvite = null; state.sentInvites = [];
    await restoreSupabase().catch(() => {});
    renderHousehold();
    renderMore();
    closeHouseholdModal();
  } catch (err) {
    const status = $("#householdStatus"); if (status) status.textContent = err.message || "Could not leave the household.";
  }
}

function renderHousehold() {
  const body = $("#householdBody");
  if (!body) return;
  if (!hasSyncConnection()) { body.innerHTML = `<p class="muted">Sign in to invite a partner.</p>`; return; }

  const hh = state.household;
  const myEmail = (state.auth?.email || "").toLowerCase();

  if (hh && Array.isArray(hh.members) && hh.members.length >= 2) {
    const partner = hh.members.find((m) => (m.email || "").toLowerCase() !== myEmail) || hh.members[0];
    body.innerHTML = `<div class="hh-linked"><span class="hh-ic" aria-hidden="true">\u{1F46B}</span>
        <div><div class="hh-title">Shared with ${escapeHtml(partner?.email || "your partner")}</div>
        <div class="muted">Bills, edits and reminders are shared between you both.</div></div></div>
      <button class="btn danger-text" id="leaveHouseholdButton" type="button">Leave household</button>
      <p class="muted sync-status" id="householdStatus"></p>`;
    $("#leaveHouseholdButton")?.addEventListener("click", leaveHousehold);
    return;
  }

  const pending = (state.sentInvites && state.sentInvites[0]) || state.lastInvite;
  const link = state.lastInvite?.link || "";
  if (pending) {
    const emailed = pending.emailed_at
      ? `We emailed the invitation on ${escapeHtml(formatDisplayDate(String(pending.emailed_at).slice(0, 10)))}.`
      : (pending.emailQueued || pending.send_email)
        ? "We're emailing them the invitation — it should arrive within about 15 minutes."
        : "";
    body.innerHTML = `<div class="hh-pending">Invitation pending for <strong>${escapeHtml(pending.email || pending.invite_email || "")}</strong></div>
      ${emailed ? `<p class="muted">${emailed} They need to sign in (or sign up) with that email address to join.</p>` : ""}
      ${link
        ? `<label class="field">${emailed ? "You can also send them this link" : "Share this link with your partner"}
            <input id="inviteLinkInput" type="text" readonly value="${escapeHtml(link)}"></label>
          <div class="btn-row"><button class="btn ghost" id="copyInviteButton" type="button">Copy link</button>
          <button class="btn ghost" id="newInviteButton" type="button">Cancel / start over</button></div>`
        : `<p class="muted">They need to sign in with that email and open your invite link to join.</p>
          <button class="btn ghost" id="newInviteButton" type="button">Send a new invite</button>`}
      <p class="muted sync-status" id="householdStatus"></p>`;
    $("#copyInviteButton")?.addEventListener("click", () => {
      const el = $("#inviteLinkInput"); if (!el) return;
      el.select();
      navigator.clipboard?.writeText(el.value).then(() => { const s = $("#householdStatus"); if (s) s.textContent = "Link copied."; }).catch(() => {});
    });
    $("#newInviteButton")?.addEventListener("click", () => { state.lastInvite = null; state.sentInvites = []; renderHousehold(); });
    return;
  }

  body.innerHTML = `<label class="field">Partner's email
      <input id="inviteEmailInput" type="email" placeholder="partner@example.com" autocomplete="off"></label>
    <button class="btn primary" id="sendInviteButton" type="button">Send invite</button>
    <p class="muted sync-status" id="householdStatus"></p>`;
  $("#sendInviteButton")?.addEventListener("click", sendHouseholdInvite);
}

function setupBillSheet() {
  const sheet = $("#billSheet");
  $("#closeBillSheet")?.addEventListener("click", closeBillSheet);
  $("#billSheetBackdrop")?.addEventListener("click", closeBillSheet);
  $("#billForm")?.addEventListener("submit", saveBillFromForm);
  $("#clearFormButton")?.addEventListener("click", () => { resetBillForm(); });
  $("#aiExtractButton")?.addEventListener("click", extractWithAi);
  fillPaymentMethodSelect();
  $("#paymentMethodInput")?.addEventListener("change", updatePayFields);

  const drop = $("#dropZone");
  const input = $("#pdfInput");
  input?.addEventListener("change", () => input.files[0] && handleBillFile(input.files[0]));
  ["dragover", "dragenter"].forEach((e) => drop?.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((e) => drop?.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove("drag"); }));
  drop?.addEventListener("drop", (ev) => { const f = ev.dataTransfer?.files?.[0]; if (f) handleBillFile(f); });
  const cam = $("#cameraInput");
  $("#scanButton")?.addEventListener("click", () => cam?.click());
  cam?.addEventListener("change", () => cam.files[0] && handleBillFile(cam.files[0]));

  const catSel = $("#categoryInput");
  if (catSel) {
    fillCategorySelect(catSel, "other");
    catSel.addEventListener("change", async () => {
      if (catSel.value !== "__new__") { catSel.dataset.prev = catSel.value; return; }
      const name = await uiPrompt("Category name", { title: "New category", placeholder: "e.g. Childcare", maxLength: 30, confirmLabel: "Add category" });
      const id = name ? addCustomCategory(name) : null;
      fillCategorySelect(catSel, id || catSel.dataset.prev || "other");
    });
  }
}

function fillCategorySelect(sel, value) {
  const opts = categoryIds().map((c) => `<option value="${c}">${escapeHtml(catMeta(c).label)}</option>`).join("");
  sel.innerHTML = opts + `<option value="__new__">+ New category…</option>`;
  sel.value = isValidCategory(value) ? value : "other";
  sel.dataset.prev = sel.value;
}

function openBillSheet(billId) {
  state.editingBillId = billId || null;
  state.currentPdfFile = null;
  resetBillForm();
  if (billId) {
    const bill = state.bills.find((b) => b.id === billId);
    if (bill) {
      $("#billSheetTitle").textContent = "Edit bill";
      $("#billerInput").value = bill.biller;
      $("#amountInput").value = bill.amount;
      $("#dueDateInput").value = bill.dueDate;
      fillCategorySelect($("#categoryInput"), bill.category);
      $("#recurrenceInput").value = bill.recurrence;
      $("#referenceInput").value = bill.reference;
      $("#notesInput").value = bill.notes;
      $("#paymentMethodInput").value = bill.paymentMethod;
      $("#billerCodeInput").value = bill.billerCode;
      $("#debitLabelInput").value = bill.debitAccountLabel;
      $("#payUrlInput").value = bill.payUrl;
      $("#amountDueNowInput").value = optionalAmount(bill.amountDueNow) ?? "";
      fillPaidBySelect(bill.paidBy);
    }
  } else {
    $("#billSheetTitle").textContent = "Add bill";
    $("#dueDateInput").value = formatDatePartsFromDate(new Date());
  }
  updatePayFields();
  $("#billSheet").classList.add("open");
  $("#billSheet").setAttribute("aria-hidden", "false");
}

function fillPaymentMethodSelect() {
  const sel = $("#paymentMethodInput");
  if (!sel || sel.options.length) return;
  sel.innerHTML = Object.entries(PAYMENT_METHODS)
    .map(([id, m]) => `<option value="${id}">${escapeHtml(m.label)}${m.auto ? " (automatic)" : ""}</option>`).join("");
  sel.value = "unknown";
}

// "Paid by" only makes sense in a shared household.
function fillPaidBySelect(value = "") {
  const sel = $("#paidByInput");
  if (!sel) return;
  const members = state.household?.members || [];
  const row = sel.closest("label");
  if (row) row.hidden = members.length < 2;
  const opts = [["", "Not set"], ...members.map((m) => [m.userId, m.userId === state.auth?.userId ? (firstName() || "You") : (String(m.email || "").split("@")[0] || "Partner")]), ["either", "Either"]];
  sel.innerHTML = opts.map(([v, l]) => `<option value="${escapeHtml(v)}">${escapeHtml(l)}</option>`).join("");
  sel.value = opts.some(([v]) => v === value) ? value : "";
}

// Shows the BPAY biller code field for BPAY bills, and the account field for automatic ones.
function updatePayFields() {
  const method = $("#paymentMethodInput")?.value || "unknown";
  const bpay = $("[data-pay-field='bpay']");
  const auto = $("[data-pay-field='auto']");
  if (bpay) bpay.hidden = !(method === "bpay" || $("#billerCodeInput")?.value);
  if (auto) auto.hidden = !(PAYMENT_METHODS[method]?.auto || $("#debitLabelInput")?.value);
}

function closeBillSheet() {
  $("#billSheet").classList.remove("open");
  $("#billSheet").setAttribute("aria-hidden", "true");
}

function resetBillForm() {
  $("#billForm").reset();
  if ($("#categoryInput")) fillCategorySelect($("#categoryInput"), "other");
  $("#recurrenceInput").value = "once";
  fillPaymentMethodSelect();
  if ($("#paymentMethodInput")) $("#paymentMethodInput").value = "unknown";
  fillPaidBySelect("");
  updatePayFields();
  $("#extractStatus").textContent = "Upload a statement or bill PDF and Cleared's AI will pull out the amount, due date, biller and reference.";
  $("#extractPreview").textContent = "";
  $("#confidenceBadge").textContent = "Waiting";
  $("#aiExtractButton").disabled = true;
}

async function saveBillFromForm(event) {
  event.preventDefault();
  const amountText = String($("#amountInput").value || "").trim();
  const amount = Number(amountText);
  const dueDate = $("#dueDateInput").value;
  // $0 is a valid amount (e.g. a statement already covered by credit).
  if (!$("#billerInput").value.trim() || amountText === "" || !Number.isFinite(amount) || amount < 0 || !dueDate) return;
  const typedUrl = $("#payUrlInput").value.trim();
  if (typedUrl && !cleanPayUrl(typedUrl)) {
    $("#extractStatus").textContent = "The payment page link must be a full web address starting with https://";
    $("#payUrlInput").focus();
    return;
  }
  const payment = {
    paymentMethod: PAYMENT_METHODS[$("#paymentMethodInput").value] ? $("#paymentMethodInput").value : "unknown",
    billerCode: cleanBillerCode($("#billerCodeInput").value),
    debitAccountLabel: maskAccountLabel($("#debitLabelInput").value),
    payUrl: cleanPayUrl(typedUrl),
    paidBy: $("#paidByInput").value || "",
    amountDueNow: optionalAmount($("#amountDueNowInput").value)
  };

  let changed = null;
  if (state.editingBillId) {
    const bill = state.bills.find((b) => b.id === state.editingBillId);
    if (bill) {
      Object.assign(bill, {
        biller: $("#billerInput").value.trim(),
        amount, dueDate,
        category: $("#categoryInput").value,
        recurrence: $("#recurrenceInput").value,
        anchorDay: normalizeAnchorDay(null, dueDate),
        reference: $("#referenceInput").value.trim(),
        notes: $("#notesInput").value.trim(),
        ...payment
      });
      // A new payment method means any earlier "didn't come out" no longer applies.
      if (!isAutomatic(bill)) bill.debitMissed = false;
      changed = bill;
    }
  } else {
    changed = normalizeBill({
      biller: $("#billerInput").value.trim(),
      amount, dueDate,
      category: $("#categoryInput").value,
      recurrence: $("#recurrenceInput").value,
      reference: $("#referenceInput").value.trim(),
      notes: $("#notesInput").value.trim(),
      fileName: state.currentPdfFile?.name || "",
      ...payment
    });
    state.bills.push(changed);
  }

  // Upload the scan to Supabase Storage (viewable until paid, then
  // auto-deleted — see applyPaid). Awaited so hasDocument only ever reflects
  // whether the file is actually stored.
  if (state.currentPdfFile && changed) {
    const file = state.currentPdfFile;
    changed.fileName = file.name || changed.fileName;
    changed.hasDocument = await saveBillDocument(changed.clientBillId, file);
  }

  markBillDirty(changed);
  closeBillSheet();
  if (state.view !== "overview" && state.view !== "bills") showView("overview"); else render();
  scheduleSync();
}

// AI extract is the only extraction path — no on-device OCR or PDF text
// parsing runs in the browser. Selecting, dropping, or scanning a file simply
// stores it and immediately sends it to the AI extractor.
function handleBillFile(file) {
  if (!file) return;
  state.currentPdfFile = file;
  $("#aiExtractButton").disabled = false;
  $("#extractPreview").textContent = `${file.name || "Selected file"} \u2022 ${humanFileSize(file.size)}`;
  extractWithAi();
}

function humanFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function extractWithAi() {
  if (!state.currentPdfFile) return;
  if (!useCloudflareSync()) { $("#extractStatus").textContent = "AI extract runs on the hosted Cleared app."; return; }
  $("#aiExtractButton").disabled = true;
  $("#extractStatus").textContent = "AI is reading the statement\u2026";
  $("#confidenceBadge").textContent = "AI";
  setExtracting(true);
  try {
    const formData = new FormData();
    formData.append("pdf", state.currentPdfFile, state.currentPdfFile.name);
    // Signed-in only: cloudflareFileRequest adds the session token and refreshes it on a 401.
    const response = await cloudflareFileRequest("/api/extract-bill", { method: "POST", body: formData });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.error || `AI service returned ${response.status}.`);
    }
    const result = payload || {};

    setExtractedField($("#billerInput"), result.biller, true);
    setExtractedField($("#amountInput"), result.amountDue, true);
    setExtractedField($("#dueDateInput"), result.dueDate, true);
    setExtractedField($("#referenceInput"), result.reference || result.invoiceNumber, true);

    const aiCat = (result.category && isValidCategory(result.category)) ? result.category
      : findBillerSmart(`${result.biller || ""} ${result.notes || ""}`).category || inferCategory(`${result.biller || ""} ${result.notes || ""}`);
    if (aiCat && $("#categoryInput")) fillCategorySelect($("#categoryInput"), aiCat);
    if (result.notes) $("#notesInput").value = result.notes;
    if (result.paymentMethod && result.paymentMethod !== "unknown" && PAYMENT_METHODS[result.paymentMethod]) $("#paymentMethodInput").value = result.paymentMethod;
    setExtractedField($("#billerCodeInput"), cleanBillerCode(result.billerCode), true);
    setExtractedField($("#payUrlInput"), cleanPayUrl(result.payUrl), true);
    updatePayFields();

    const confidence = Math.max(0, Math.min(1, Number(result.confidence || 0)));
    $("#extractStatus").textContent = confidence >= 0.75
      ? "AI extracted the bill details. Check them before saving."
      : "AI found likely details, but some fields may need checking.";
    $("#confidenceBadge").textContent = `${Math.round(confidence * 100)}%`;
  } catch (err) {
    const message = String(err?.message || "Unknown extraction error").replace(/\s+/g, " ").trim();
    $("#extractStatus").textContent = `AI extract failed: ${message.slice(0, 180)}`;
    $("#confidenceBadge").textContent = "Error";
  } finally {
    $("#aiExtractButton").disabled = false;
    setExtracting(false);
  }
}

function setExtractedField(input, value, overwrite = false) {
  if (!input || value === undefined || value === null || value === "") return;
  if (overwrite || !input.value) input.value = value;
}
