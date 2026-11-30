/* Cleared — In-app dialogs and modal accessibility (Phase 5a).
   - uiConfirm / uiAlert / uiPrompt replace the browser's confirm(), alert()
     and prompt() with dialogs that match the app and work with a keyboard
     and screen reader. They return Promises.
   - setupModalA11y() gives every sheet and modal in index.html the same
     behaviour: announced as a dialog, focus moves into it, Tab stays inside,
     Escape closes it, and focus returns to where it was. */
"use strict";

const FOCUSABLE = 'a[href], button:not([disabled]):not([hidden]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function visibleFocusables(root) {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter((el) => !el.closest("[hidden]") && el.getClientRects().length > 0);
}

// Keeps Tab / Shift+Tab inside `root`.
function trapTab(event, root) {
  if (event.key !== "Tab") return;
  const items = visibleFocusables(root);
  if (!items.length) { event.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}

/* ---------------- in-app dialogs ---------------- */
let _dialogQueue = Promise.resolve();

// opts: { title, message, confirmLabel, cancelLabel (null = no cancel), danger, input: { label, value, placeholder, maxLength } }
// Resolves { ok, value }. Dialogs opened while one is showing wait their turn.
function uiDialog(opts) {
  const run = () => new Promise((resolve) => {
    const previous = document.activeElement;
    const root = document.createElement("div");
    root.className = "modal-backdrop ui-dialog";
    const titleId = `uiDialogTitle${Date.now()}`, bodyId = `uiDialogBody${Date.now()}`;
    root.innerHTML = `<div class="modal-card" role="${opts.cancelLabel === null ? "alertdialog" : "dialog"}" aria-modal="true" aria-labelledby="${titleId}" aria-describedby="${bodyId}">
        <h2 id="${titleId}">${escapeHtml(opts.title || "Cleared")}</h2>
        ${opts.message ? `<p class="ui-dialog-body" id="${bodyId}">${escapeHtml(opts.message)}</p>` : `<span id="${bodyId}" hidden></span>`}
        ${opts.input ? `<label class="field">${escapeHtml(opts.input.label || "")}<input type="text" class="ui-dialog-input" maxlength="${Number(opts.input.maxLength) || 60}" value="${escapeHtml(opts.input.value || "")}" placeholder="${escapeHtml(opts.input.placeholder || "")}"></label>` : ""}
        <div class="ui-dialog-actions">
          ${opts.cancelLabel === null ? "" : `<button class="btn ghost" type="button" data-ui="cancel">${escapeHtml(opts.cancelLabel || "Cancel")}</button>`}
          <button class="btn ${opts.danger ? "danger" : "primary"}" type="button" data-ui="ok">${escapeHtml(opts.confirmLabel || "OK")}</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    const input = root.querySelector(".ui-dialog-input");
    const finish = (ok) => {
      root.removeEventListener("keydown", onKey);
      root.remove();
      if (previous && typeof previous.focus === "function") previous.focus({ preventScroll: true });
      resolve({ ok, value: input ? input.value.trim() : undefined });
    };
    const onKey = (event) => {
      if (event.key === "Escape") { event.preventDefault(); finish(opts.cancelLabel === null); return; }
      if (event.key === "Enter" && input && document.activeElement === input) { event.preventDefault(); finish(true); return; }
      trapTab(event, root);
    };
    root.addEventListener("keydown", onKey);
    root.querySelector('[data-ui="ok"]').addEventListener("click", () => finish(true));
    root.querySelector('[data-ui="cancel"]')?.addEventListener("click", () => finish(false));
    root.addEventListener("click", (event) => { if (event.target === root) finish(opts.cancelLabel === null); });
    (input || root.querySelector(opts.danger ? '[data-ui="cancel"]' : '[data-ui="ok"]') || root.querySelector('[data-ui="ok"]')).focus();
  });
  const next = _dialogQueue.then(run, run);
  _dialogQueue = next.catch(() => {});
  return next;
}

async function uiConfirm(message, opts = {}) {
  const result = await uiDialog({ title: opts.title || "Are you sure?", message, confirmLabel: opts.confirmLabel || "OK", cancelLabel: opts.cancelLabel || "Cancel", danger: opts.danger });
  return result.ok;
}

async function uiAlert(message, opts = {}) {
  await uiDialog({ title: opts.title || "Cleared", message, confirmLabel: opts.confirmLabel || "OK", cancelLabel: null });
}

async function uiPrompt(label, opts = {}) {
  const result = await uiDialog({ title: opts.title || label, message: opts.message || "", input: { label: opts.title ? label : "", value: opts.value, placeholder: opts.placeholder, maxLength: opts.maxLength }, confirmLabel: opts.confirmLabel || "Save", cancelLabel: "Cancel" });
  return result.ok && result.value ? result.value : null;
}

/* ---------------- sheets and modals already in index.html ---------------- */
/* ---- "i" info buttons (1 Dec) ----
   A settings row keeps a short status; the longer explanation sits behind a
   small "i" button and opens in the app's own dialog (uiAlert above).
   Markup:  <button class="info-btn" type="button" data-info="push" aria-label="About phone notifications">…</button>
   Text:    registerInfo("push", { title: "Phone notifications", text: () => "…" })
            text may be a string or a function (so it can follow the row's state).
   One delegated listener (setupInfoButtons, called from init) serves them all. */
const _infoTopics = {};
function registerInfo(key, topic) { _infoTopics[key] = topic; }

function infoTopicText(key) {
  const topic = _infoTopics[key];
  if (!topic) return "";
  return typeof topic.text === "function" ? topic.text() : String(topic.text || "");
}

function setupInfoButtons() {
  document.addEventListener("click", (event) => {
    const button = event.target?.closest?.(".info-btn[data-info]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    const topic = _infoTopics[button.dataset.info];
    if (topic) uiAlert(infoTopicText(button.dataset.info), { title: topic.title, confirmLabel: "Got it" });
  });
}

function setupModalA11y() {
  const roots = Array.from(document.querySelectorAll(".sheet, .modal-backdrop")).filter((el) => !el.classList.contains("ui-dialog"));
  const isOpen = (el) => (el.classList.contains("sheet") ? el.classList.contains("open") : !el.hidden);
  const returnFocus = new WeakMap();

  roots.forEach((root) => {
    const panel = root.querySelector(".sheet-panel, .modal-card") || root;
    const heading = panel.querySelector("h2");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("tabindex", "-1"); // focusable itself, so opening never needs to pick a field
    panel.setAttribute("aria-modal", "true");
    if (heading) {
      if (!heading.id) heading.id = `${root.id || "modal"}Heading`;
      panel.setAttribute("aria-labelledby", heading.id);
    }

    const closeControl = () => panel.querySelector('.icon-btn[aria-label="Close"]') || panel.querySelector('[id^="skip"], [id^="cancel"]');

    root.addEventListener("keydown", (event) => {
      if (!isOpen(root)) return;
      if (event.key === "Escape") {
        const close = closeControl();
        if (close) { event.preventDefault(); close.click(); }
        return;
      }
      trapTab(event, panel);
    });

    let wasOpen = isOpen(root);
    new MutationObserver(() => {
      const open = isOpen(root);
      if (open === wasOpen) return;
      wasOpen = open;
      if (open) {
        returnFocus.set(root, document.activeElement);
        // Move focus to the panel itself, not to a field: focusing a field
        // scrolls to it and opens the phone's keyboard, which should only
        // happen when someone taps the field. Screen readers and keyboards
        // still land inside the dialog. (Fix, 1 Dec: opening a bill jumped
        // into "Amount due now".) If the opener already put focus somewhere
        // inside, that's left alone.
        setTimeout(() => {
          if (!isOpen(root) || panel.contains(document.activeElement)) return;
          panel.focus({ preventScroll: true });
        }, 60);
      } else {
        const back = returnFocus.get(root);
        if (back && document.contains(back) && typeof back.focus === "function") back.focus({ preventScroll: true });
      }
    }).observe(root, { attributes: true, attributeFilter: ["class", "hidden"] });
  });
}
