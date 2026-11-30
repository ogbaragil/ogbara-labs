/* Cleared — Bill detail sheet, add/edit form, scanning and the paid / reschedule / delete dialogs.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ---------------- Bill detail sheet ---------------- */
function setupDetailSheet() {
  $("#closeDetailSheet")?.addEventListener("click", closeDetailSheet);
  $("#detailSheetBackdrop")?.addEventListener("click", closeDetailSheet);
}

function openDetailSheet(billId) {
  const bill = state.bills.find((b) => b.id === billId);
  if (!bill) return;
  state.detailBillId = billId;
  const cat = catMeta(bill.category);
  const st = billStatus(bill);
  const meta = STATUS_META[st];
  const body = $("#detailBody");
  const historyRows = [];
  if (bill.status === "paid" && bill.paidAt) historyRows.push(`<div class="dt-hist"><span>${formatDisplayDate(bill.paidAt)}</span><span class="paid-tag">Paid \u2713</span><strong>${money(billAmount(bill))}</strong></div>`);
  const method = PAYMENT_METHODS[bill.paymentMethod] || PAYMENT_METHODS.unknown;
  const suggestion = bill.status === "unpaid" ? suggestPaymentMethod(bill) : null;
  const dueNow = optionalAmount(bill.amountDueNow);
  const copyRow = (label, value) => `<div class="pay-row"><span class="muted">${label}</span><strong>${escapeHtml(value)}</strong><button class="btn ghost sm" data-copy="${escapeHtml(value)}" type="button">Copy</button></div>`;
  let payHost = "";
  try { payHost = bill.payUrl ? new URL(bill.payUrl).hostname : ""; } catch { payHost = ""; }
  const payBox = `<div class="pay-box">
      <h4>How it's paid</h4>
      <div class="pay-row"><span class="muted">Method</span><strong>${escapeHtml(method.label)}</strong></div>
      ${autoPending(bill) ? `<p class="pay-note">Debits automatically on ${escapeHtml(formatDisplayDate(bill.dueDate))}${bill.debitAccountLabel ? ` from ${escapeHtml(bill.debitAccountLabel)}` : ""}.</p>` : ""}
      ${!autoPending(bill) && bill.debitAccountLabel ? `<div class="pay-row"><span class="muted">Account</span><strong>${escapeHtml(bill.debitAccountLabel)}</strong></div>` : ""}
      ${bill.billerCode ? copyRow("Biller code", bill.billerCode) : ""}
      ${bill.reference ? copyRow(bill.billerCode ? "Reference (CRN)" : "Reference", bill.reference) : ""}
      ${bill.paidBy && paidByLabel(bill.paidBy) ? `<div class="pay-row"><span class="muted">Paid by</span><strong>${escapeHtml(paidByLabel(bill.paidBy))}</strong></div>` : ""}
      ${bill.payUrl && payHost ? `<a class="btn ghost sm pay-link" href="${escapeHtml(bill.payUrl)}" target="_blank" rel="noopener noreferrer">Open payment page \u00b7 ${escapeHtml(payHost)}</a>` : ""}
      ${bill.status === "unpaid" ? `<form class="due-now-form" id="dtDueNowForm">
        <label>Amount due now<input id="dtDueNowInput" type="number" min="0" step="0.01" value="${dueNow ?? ""}" placeholder="${escapeHtml(String(bill.amount))}"></label>
        <button class="btn ghost sm" type="submit">Save</button>
        <p class="pay-note">If the biller now asks for a different amount (e.g. after a credit), enter it here. Leave blank to use the bill's ${money(bill.amount)}.</p>
      </form>` : ""}
    </div>`;
  if (bill.rescheduleNotes) historyRows.push(`<div class="dt-hist"><span>Rescheduled</span><span class="muted">${escapeHtml(bill.rescheduleNotes)}</span><strong></strong></div>`);
  body.innerHTML = `
    <div class="dt-hero">
      <span class="dt-icon" style="background:${cat.color};">${cat.glyph}</span>
      <h2>${escapeHtml(bill.biller)}</h2>
      <p class="dt-amount">${money(billAmount(bill))}</p>
      ${bill.status === "unpaid" && dueNow !== null && dueNow !== Number(bill.amount) ? `<p class="dt-sub">Due now \u00b7 bill was ${money(bill.amount)}</p>` : ""}
      ${bill.status === "paid" && optionalAmount(bill.amountPaid) !== null && optionalAmount(bill.amountPaid) !== Number(bill.amount) ? `<p class="dt-sub">Paid \u00b7 bill was ${money(bill.amount)}</p>` : ""}
      <span class="dt-status" style="color:${meta.color};background:${meta.color}1a">${escapeHtml(relativeDue(bill))}</span>
    </div>
    ${awaitingConfirmation(bill) ? `<div class="confirm-box">
      <p><strong>Did ${money(billAmount(bill))} come out on ${escapeHtml(formatDisplayDate(bill.dueDate))}?</strong></p>
      <div class="confirm-actions"><button class="btn primary sm" data-confirm-debit="${bill.id}" type="button">Yes, it came out</button><button class="btn ghost sm" data-missed-debit="${bill.id}" type="button">No</button></div>
    </div>` : ""}
    ${bill.status === "unpaid" && bill.debitMissed ? `<div class="warn-box">The automatic debit didn't go through, so this one needs paying by hand.</div>` : ""}
    ${suggestion ? `<div class="suggest-box">
      <p>The notes suggest this bill is paid by <strong>${escapeHtml(PAYMENT_METHODS[suggestion].label)}</strong>.</p>
      <div class="confirm-actions"><button class="btn primary sm" id="dtAcceptMethod" type="button">Set to ${escapeHtml(PAYMENT_METHODS[suggestion].label)}</button><button class="btn ghost sm" id="dtChooseMethod" type="button">Choose another</button></div>
    </div>` : ""}
    <div class="dt-grid">
      <div><span class="muted">Category</span><strong>${cat.label}</strong></div>
      <div><span class="muted">Due date</span><strong>${formatDisplayDate(bill.dueDate)}</strong></div>
      <div><span class="muted">Repeats</span><strong>${RECURRENCE[bill.recurrence].label}</strong></div>
      <div><span class="muted">Reminder</span><strong>${state.settings.reminderLeadDays === 0 ? "On due date" : `${state.settings.reminderLeadDays} day${state.settings.reminderLeadDays === 1 ? "" : "s"} before`}</strong></div>
      ${bill.notes ? `<div class="dt-wide"><span class="muted">Notes</span><strong>${escapeHtml(bill.notes)}</strong></div>` : ""}
    </div>
    ${payBox}
    <div class="dt-actions">
      ${bill.status === "unpaid" && bill.hasDocument
        ? `<button class="btn ghost" id="dtViewDocument" type="button">View scanned document</button>`
        : ""}
      ${bill.status === "unpaid"
        ? `<button class="btn primary" id="dtMarkPaid" type="button">Mark as paid</button>
           <button class="btn ghost" id="dtReschedule" type="button">Reschedule</button>`
        : `<button class="btn ghost" id="dtMarkUnpaid" type="button">Mark as unpaid</button>`}
      <button class="btn ghost" id="dtEdit" type="button">Edit</button>
      <button class="btn danger-text" id="dtDelete" type="button">Delete</button>
    </div>
    ${historyRows.length ? `<div class="dt-history"><h4>History</h4>${historyRows.join("")}</div>` : ""}`;
  $("#dtViewDocument")?.addEventListener("click", () => openDocumentViewer(bill));
  $("#dtMarkPaid")?.addEventListener("click", () => { closeDetailSheet(); openPaidModal(bill); });
  $("#dtReschedule")?.addEventListener("click", () => { closeDetailSheet(); openRescheduleModal(bill); });
  $("#dtMarkUnpaid")?.addEventListener("click", () => { bill.status = "unpaid"; bill.paidAt = ""; bill.amountPaid = null; markBillDirty(bill); closeDetailSheet(); render(); scheduleSync(); });
  bindDebitButtons(body);
  $("#dtAcceptMethod")?.addEventListener("click", () => { bill.paymentMethod = suggestion; markBillDirty(bill); render(); scheduleSync(); openDetailSheet(bill.id); });
  $("#dtChooseMethod")?.addEventListener("click", () => { closeDetailSheet(); openBillSheet(bill.id); $("#paymentMethodInput")?.focus(); });
  $("#dtDueNowForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    bill.amountDueNow = optionalAmount($("#dtDueNowInput").value);
    markBillDirty(bill); render(); scheduleSync(); openDetailSheet(bill.id);
  });
  $$("[data-copy]", body).forEach((b) => b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "Copied"; }
    catch { b.textContent = "Copy failed"; }
    setTimeout(() => { b.textContent = "Copy"; }, 1500);
  }));
  $("#dtEdit")?.addEventListener("click", () => { closeDetailSheet(); openBillSheet(bill.id); });
  $("#dtDelete")?.addEventListener("click", () => {
    closeDetailSheet();
    openDeleteModal(bill);
  });
  $("#detailSheet").classList.add("open");
  $("#detailSheet").setAttribute("aria-hidden", "false");
}

function closeDetailSheet() {
  $("#detailSheet").classList.remove("open");
  $("#detailSheet").setAttribute("aria-hidden", "true");
  state.detailBillId = null;
}

function deleteBill(id) {
  const bill = state.bills.find((b) => b.id === id);
  state.bills = state.bills.filter((b) => b.id !== id);
  if (bill) {
    addTombstone(bill.clientBillId || bill.id); queueDelete(bill.clientBillId || bill.id);
    if (bill.hasDocument) deleteBillDocument(bill.clientBillId);
  }
  saveBills();
  closeDetailSheet();
  render();
  scheduleSync();
}

// All rows that belong to the same recurring bill: matched on seriesId only.
// (An older biller+category match also caught unrelated bills — e.g. two
// separate Telstra accounts — so "delete all occurrences" could remove both.)
function seriesMembers(bill) {
  if (!bill) return [];
  const sid = bill.seriesId || bill.clientBillId;
  return state.bills.filter((b) => (b.seriesId || b.clientBillId) === sid);
}

// Delete just the current instance but keep the bill repeating: roll its due
// date forward to the next occurrence.
function skipOccurrence(id) {
  const bill = state.bills.find((b) => b.id === id);
  if (!bill) return;
  if (bill.recurrence === "once") { deleteBill(id); return; }
  const anchorDay = normalizeAnchorDay(bill.anchorDay, bill.dueDate);
  const next = advance(dateFromInput(bill.dueDate), RECURRENCE[bill.recurrence], anchorDay);
  bill.dueDate = formatDatePartsFromDate(next);
  bill.status = "unpaid";
  bill.paidAt = "";
  bill.remindedFor = [];
  bill.rescheduleNotes = "";
  if (bill.hasDocument) {
    deleteBillDocument(bill.clientBillId);
    bill.hasDocument = false;
  }
  markBillDirty(bill);
  closeDetailSheet();
  render();
  scheduleSync();
}

// Delete every occurrence of this recurring bill (past, present and future).
// Stop a recurring bill: delete its current and upcoming (unpaid) occurrences.
// Paid records in the series stay, so spending history and the forecast's
// past months are unchanged. A paid record can still be deleted on its own.
function deleteOccurrences(id) {
  const bill = state.bills.find((b) => b.id === id);
  if (!bill) return;
  const doomed = seriesMembers(bill).filter((b) => b.status !== "paid");
  if (!doomed.length) { deleteBill(id); return; }
  const ids = new Set(doomed.map((b) => b.id));
  doomed.forEach((b) => {
    addTombstone(b.clientBillId || b.id); queueDelete(b.clientBillId || b.id);
    if (b.hasDocument) deleteBillDocument(b.clientBillId);
  });
  state.bills = state.bills.filter((b) => !ids.has(b.id));
  saveBills();
  closeDetailSheet();
  render();
  scheduleSync();
}

function openDeleteModal(bill) {
  state.deleteBillId = bill.id;
  const isRecurring = bill.recurrence !== "once";
  const members = seriesMembers(bill);
  const seriesCount = members.length;
  const recurLabel = (RECURRENCE[bill.recurrence]?.label || "").toLowerCase();

  const oneBtn = $("#deleteOneButton");
  const seriesBtn = $("#deleteSeriesButton");
  let message;

  const paidCount = members.filter((b) => b.status === "paid" && b.id !== bill.id).length;
  const paidLabel = `${paidCount} paid record${paidCount === 1 ? "" : "s"}`;

  if (isRecurring) {
    state.deleteMode = "recurring";
    const keptNote = paidCount ? ` Your ${paidLabel} stay in your history.` : "";
    message = `${escapeHtml(bill.biller)} repeats ${escapeHtml(recurLabel)}. Delete just this occurrence and it keeps repeating, or stop the bill so it no longer repeats.${keptNote}`;
    oneBtn.textContent = "Delete this occurrence";
    seriesBtn.hidden = false;
    seriesBtn.textContent = paidCount ? `Stop this bill (keeps ${paidLabel})` : "Stop this bill";
  } else if (bill.status === "paid" && seriesCount > 1) {
    // A paid record from a recurring bill: deleting it removes only this record.
    state.deleteMode = "single";
    message = `Delete this paid ${escapeHtml(bill.biller)} record from your history? Other ${escapeHtml(bill.biller)} bills aren't affected, and this can't be undone.`;
    oneBtn.textContent = "Delete this record";
    seriesBtn.hidden = true;
  } else {
    state.deleteMode = "single";
    message = `Delete ${escapeHtml(bill.biller)}? This removes it from this device and your account, and can't be undone.`;
    oneBtn.textContent = "Delete";
    seriesBtn.hidden = true;
  }

  $("#deleteModalText").innerHTML = message;
  $("#deleteModal").hidden = false;
}

function closeDeleteModal() {
  $("#deleteModal").hidden = true;
  state.deleteBillId = null;
  state.deleteSeriesId = null;
  state.deleteMode = "single";
}

function addTombstone(clientBillId) {
  if (!clientBillId) return;
  const key = String(clientBillId);
  state.tombstones = pruneTombstones(state.tombstones.filter((t) => t.clientBillId !== key));
  state.tombstones.push({ clientBillId: key, deletedAt: Date.now() });
  saveTombstones();
}

function pruneTombstones(list) {
  const now = Date.now();
  return (Array.isArray(list) ? list : [])
    .filter((t) => t && t.clientBillId && (!t.deletedAt || now - Number(t.deletedAt) < TOMBSTONE_TTL_MS));
}

function tombstonedIds() {
  return new Set(state.tombstones.map((t) => t.clientBillId));
}

function saveTombstones() { localStorage.setItem(TOMB_KEY, JSON.stringify(state.tombstones)); }

/* ---------------- modals (paid / reschedule / reset) ---------------- */
/* ---------------- first-name prompt ---------------- */
function maybeAskName() {
  if (!hasActiveSession()) return;
  const name = String(state.settings?.firstName || "").trim();
  if (name || state.settings?.namePrompted) return;
  openNameModal();
}

function openNameModal() {
  const modal = $("#nameModal");
  if (!modal) return;
  const input = $("#firstNameInput");
  if (input) input.value = state.settings.firstName || "";
  modal.hidden = false;
  // No automatic focus: this opens by itself, so the keyboard waits for a tap.
}

function closeNameModal() {
  const modal = $("#nameModal");
  if (modal) modal.hidden = true;
}

function saveFirstName(skip) {
  if (!skip) {
    const value = ($("#firstNameInput")?.value || "").trim().slice(0, 40);
    if (value) state.settings.firstName = value;
  }
  state.settings.namePrompted = true;
  saveSettings();
  closeNameModal();
  render();
  syncReminderSettingsQuietly();
}

function setupModals() {
  $("#closeDocViewerButton")?.addEventListener("click", closeDocumentViewer);
  $("#paidForm")?.addEventListener("submit", (e) => { e.preventDefault(); savePaidBill(); });
  $("#closePaidButton")?.addEventListener("click", closePaidModal);
  $("#cancelPaidButton")?.addEventListener("click", closePaidModal);
  $("#rescheduleForm")?.addEventListener("submit", (e) => { e.preventDefault(); saveRescheduledBill(); });
  $("#closeRescheduleButton")?.addEventListener("click", closeRescheduleModal);
  $("#cancelRescheduleButton")?.addEventListener("click", closeRescheduleModal);
  $("#resetPasswordForm")?.addEventListener("submit", (e) => { e.preventDefault(); updatePassword(); });
  $("#closeResetPasswordButton")?.addEventListener("click", closeResetPasswordModal);
  $("#cancelResetPasswordButton")?.addEventListener("click", closeResetPasswordModal);
  $("#nameForm")?.addEventListener("submit", (e) => { e.preventDefault(); saveFirstName(false); });
  $("#skipNameButton")?.addEventListener("click", () => saveFirstName(true));
  $("#deleteOneButton")?.addEventListener("click", () => {
    const id = state.deleteBillId;
    const mode = state.deleteMode;
    closeDeleteModal();
    if (!id) return;
    if (mode === "recurring") skipOccurrence(id);
    else deleteBill(id);
  });
  $("#deleteSeriesButton")?.addEventListener("click", () => { const id = state.deleteBillId; closeDeleteModal(); if (id) deleteOccurrences(id); });
  $("#cancelDeleteButton")?.addEventListener("click", closeDeleteModal);
  $("#closeDeleteButton")?.addEventListener("click", closeDeleteModal);
}

function openPaidModal(bill) {
  state.paidBillId = bill.id;
  $("#paidDateInput").value = formatDatePartsFromDate(new Date());
  $("#paymentNotesInput").value = "";
  $("#amountPaidInput").value = String(billAmount(bill));
  $("#paidStatus").textContent = `Confirm the date and amount you paid ${bill.biller}.`;
  $("#paidModal").hidden = false;
}
function closePaidModal() { $("#paidModal").hidden = true; state.paidBillId = null; }

// Shows the stored scan for a bill. The file comes through Cleared's own
// server and is shown from a local copy (a blob: URL): Chrome won't display a
// PDF framed straight from Storage. PDFs get a panel (Open full screen,
// Download) instead of an inline preview; photos show inline. Whether it's a PDF or a photo is read
// from the file itself, not its name. Scans live in Supabase Storage (see
// functions/api/documents.js) until the bill is marked paid.
let _docViewerUrl = null;
function releaseDocViewerUrl() {
  if (_docViewerUrl) { try { URL.revokeObjectURL(_docViewerUrl); } catch { /* ignore */ } }
  _docViewerUrl = null;
}

function documentKind(type, fileName) {
  const t = String(type || "").toLowerCase();
  if (t === "application/pdf") return "pdf";
  if (/^image\/(jpeg|png|webp|gif)$/.test(t)) return "image";
  if (t.startsWith("image/")) return "other"; // e.g. HEIC: most browsers can't show it inline
  if (!t || t === "application/octet-stream") return /\.pdf$/i.test(fileName || "") ? "pdf" : "other";
  return "other";
}

async function openDocumentViewer(bill) {
  const modal = $("#docViewerModal");
  const body = $("#docViewerBody");
  if (!modal || !body) return;
  $("#docViewerTitle").textContent = bill.biller ? `${bill.biller} scan` : "Scanned document";
  releaseDocViewerUrl();
  body.innerHTML = `<p class="muted" role="status">Loading\u2026</p>`;
  modal.hidden = false;
  state.docViewerBillId = bill.id;

  const result = await getBillDocument(bill.clientBillId);
  if (state.docViewerBillId !== bill.id) return; // closed, or superseded by a newer open
  if (!result.blob) {
    const message = result.error === "missing"
      ? "This scan isn't stored any more. Scans are removed when a bill is marked paid."
      : result.error === "offline"
        ? "You're offline. Connect to the internet to see this scan."
        : "Couldn't load this scan just now.";
    body.innerHTML = `<p class="muted">${escapeHtml(message)}</p>${result.error === "missing" ? "" : `<p class="doc-viewer-retry"><button class="btn ghost sm" id="docViewerRetry" type="button">Try again</button></p>`}`;
    $("#docViewerRetry", body)?.addEventListener("click", () => openDocumentViewer(bill));
    return;
  }

  const kind = documentKind(result.blob.type, bill.fileName);
  const blob = kind === "pdf" && result.blob.type !== "application/pdf" ? new Blob([result.blob], { type: "application/pdf" }) : result.blob;
  _docViewerUrl = URL.createObjectURL(blob);
  const url = escapeHtml(_docViewerUrl);
  const ext = { pdf: "pdf", image: (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg") }[kind] || (blob.type === "image/heic" ? "heic" : "bin");
  const base = String(bill.fileName || `${bill.biller || "bill"} scan`).replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\\/:*?"<>|]/g, "-").slice(0, 80) || "bill scan";
  const actions = `<div class="doc-viewer-actions">
      ${kind === "other" ? "" : `<a class="btn ghost sm" href="${url}" target="_blank" rel="noopener">Open full screen</a>`}
      <a class="btn ghost sm" href="${url}" download="${escapeHtml(`${base}.${ext}`)}">Download</a>
    </div>`;
  if (kind === "pdf") {
    // No inline PDF preview (Gilbert, 1 Dec): phones such as Chrome for
    // Android can't show a PDF inside a page, which left a grey broken box.
    // A plain panel instead; Open full screen uses the phone's own PDF viewer.
    const size = blob.size >= 1048576 ? `${(blob.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(blob.size / 1024))} KB`;
    body.innerHTML = `<div class="doc-panel">
      <svg class="doc-panel-ic" viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/></svg>
      <p class="doc-panel-name">${escapeHtml(`${base}.pdf`)}</p>
      <p class="doc-panel-meta">PDF scan \u00b7 ${size}</p>
      <p class="doc-panel-hint">Tap Open full screen to view it.</p>
      <div class="doc-panel-actions">
        <a class="btn primary" href="${url}" target="_blank" rel="noopener">Open full screen</a>
        <a class="btn ghost" href="${url}" download="${escapeHtml(`${base}.pdf`)}">Download</a>
      </div>
    </div>`;
  } else if (kind === "image") {
    body.innerHTML = `<img src="${url}" alt="Scanned bill" class="doc-viewer-img">${actions}`;
    $(".doc-viewer-img", body)?.addEventListener("error", () => {
      const img = $(".doc-viewer-img", body);
      if (img) img.outerHTML = `<p class="muted">This photo can't be shown here. Download it to view.</p>`;
    });
  } else {
    body.innerHTML = `<p class="muted">This scan can't be shown here. Download it to view.</p>${actions}`;
  }
}

function closeDocumentViewer() {
  const modal = $("#docViewerModal");
  if (modal) modal.hidden = true;
  const body = $("#docViewerBody");
  if (body) body.innerHTML = "";
  state.docViewerBillId = null;
  releaseDocViewerUrl();
}

function savePaidBill() {
  const bill = state.bills.find((b) => b.id === state.paidBillId);
  if (!bill) return;
  applyPaid(bill, $("#paidDateInput").value, $("#paymentNotesInput").value.trim(), $("#amountPaidInput").value);
  closePaidModal();
}

function applyPaid(bill, paidDate, notes, amountPaid) {
  const paidAmount = optionalAmount(amountPaid) ?? billAmount(bill);
  bill.status = "paid";
  bill.paidAt = paidDate || formatDatePartsFromDate(new Date());
  bill.paymentNotes = notes || "";
  bill.amountPaid = paidAmount;
  // The scan is only needed while the bill is unpaid — remove it now so we
  // don't keep hold of financial documents longer than necessary.
  if (bill.hasDocument) {
    deleteBillDocument(bill.clientBillId);
    bill.hasDocument = false;
  }
  markBillDirty(bill);
  // Recurring bills: spawn the next occurrence as unpaid so the schedule
  // continues, and demote this paid one to a one-off so it isn't projected twice.
  if (bill.recurrence !== "once") {
    const anchorDay = normalizeAnchorDay(bill.anchorDay, bill.dueDate);
    const next = advance(dateFromInput(bill.dueDate), RECURRENCE[bill.recurrence], anchorDay);
    // Payment details carry forward; the amount due now and amount paid
    // belong to this cycle only, so the next one starts without them.
    const spawned = normalizeBill({
      biller: bill.biller, amount: bill.amount, dueDate: formatDatePartsFromDate(next),
      category: bill.category, recurrence: bill.recurrence, anchorDay,
      seriesId: bill.seriesId, reference: bill.reference, notes: bill.notes,
      paymentMethod: bill.paymentMethod, billerCode: bill.billerCode,
      debitAccountLabel: bill.debitAccountLabel, payUrl: bill.payUrl, paidBy: bill.paidBy
    });
    state.bills.push(spawned);
    bill.recurrence = "once";
    markBillDirty(bill);
    markBillDirty(spawned);
  }
  render();
  scheduleSync();
}

function openRescheduleModal(bill) {
  state.rescheduleBillId = bill.id;
  $("#rescheduleDateInput").value = bill.dueDate;
  $("#rescheduleNotesInput").value = "";
  $("#rescheduleStatus").textContent = `Choose a new due date for ${bill.biller}.`;
  $("#rescheduleModal").hidden = false;
}
function closeRescheduleModal() { $("#rescheduleModal").hidden = true; state.rescheduleBillId = null; }
function saveRescheduledBill() {
  const bill = state.bills.find((b) => b.id === state.rescheduleBillId);
  if (!bill) return;
  bill.dueDate = $("#rescheduleDateInput").value || bill.dueDate;
  bill.rescheduleNotes = $("#rescheduleNotesInput").value.trim();
  bill.remindedFor = [];
  markBillDirty(bill);
  closeRescheduleModal();
  render();
  scheduleSync();
}
