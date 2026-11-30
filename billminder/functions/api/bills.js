const jsonHeaders = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};
const DEFAULT_SUPABASE_URL = "https://qfjudxzxyvqraogwskwc.supabase.co";

export async function onRequestGet({ request, env }) {
  const configError = validateConfig(env);
  if (configError) return configError;

  const authToken = getBearerToken(request);
  const user = authToken ? await getSupabaseUser(env, authToken) : null;
  if (!user) return unauthorized();

  const membership = await getUserHouseholdId(env, user.id, authToken);
  if (membership.error) return membership.error;
  const householdId = membership.householdId;

  const scope = householdId
    ? `household_id=eq.${encodeURIComponent(householdId)}`
    : `user_id=eq.${encodeURIComponent(user.id)}`;

  // Page through every row. Supabase caps a single response (1,000 rows by
  // default), and newer clients treat this list as complete, so a silently
  // truncated list must never be returned.
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await supabaseFetch(
      env,
      `/rest/v1/bills?${scope}&select=*&order=id.asc&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
      { headers: { Authorization: `Bearer ${authToken}` } }
    );
    if (!response.ok) {
      return errorResponse(await response.text(), response.status);
    }
    const batch = await response.json();
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) {
      return listResponse(env, request, authToken, rows);
    }
  }
  return errorResponse("Too many bills to sync in one request.", 413);
}

// Clients that understand deletion records ask for them with ?includeDeleted=1.
// Older cached clients get the original response shape.
async function listResponse(env, request, authToken, rows) {
  const payload = { bills: rows.map(fromSupabaseRow) };
  if (new URL(request.url).searchParams.get("includeDeleted") === "1") {
    const deletions = await fetchDeletions(env, authToken, null);
    if (deletions.error) return deletions.error;
    payload.deleted = deletions.ids;
    payload.complete = true;
  }
  return jsonResponse(payload);
}

export async function onRequestPost({ request, env }) {
  const configError = validateConfig(env);
  if (configError) return configError;

  const authToken = getBearerToken(request);
  const user = authToken ? await getSupabaseUser(env, authToken) : null;
  if (!user) return unauthorized();

  const payload = await request.json().catch(() => null);
  const appInstanceId = payload?.appInstanceId;
  const bills = Array.isArray(payload?.bills) ? payload.bills : [];
  const membership = await getUserHouseholdId(env, user.id, authToken);
  if (membership.error) return membership.error;
  const householdId = membership.householdId;
  const allRows = bills.map((bill) => toSupabaseRow(bill, appInstanceId, user.id, householdId));

  // Never re-create a bill that was deleted on another device or by a
  // household partner — tell the client to drop its copy instead.
  const deletions = await fetchDeletions(env, authToken, allRows.map((row) => row.client_bill_id));
  if (deletions.error) return deletions.error;
  const blocked = new Set(deletions.ids);
  const rows = allRows.filter((row) => !blocked.has(row.client_bill_id));

  const result = await syncUserBills(env, rows, user.id, authToken, householdId);
  if (result.error) return result.error;

  // Safety net: a paid bill should never keep a stored document, even if the
  // client's own delete call (fired when the bill was marked paid) never
  // reached the server — e.g. the app was closed offline before it synced.
  // Uses the prepared rows, which carry each bill's real author.
  await purgePaidDocuments(env, result.prepared, user.id, householdId);

  return jsonResponse({ ok: true, synced: result.synced, deleted: Array.from(blocked) });
}

export async function onRequestDelete({ request, env }) {
  const configError = validateConfig(env);
  if (configError) return configError;

  const authToken = getBearerToken(request);
  const user = authToken ? await getSupabaseUser(env, authToken) : null;
  if (!user) return unauthorized();

  const payload = await request.json().catch(() => null);
  const clientBillIds = Array.isArray(payload?.clientBillIds)
    ? payload.clientBillIds.map((id) => String(id)).filter(Boolean)
    : [];

  if (!clientBillIds.length) {
    return jsonResponse({ ok: true, deleted: 0 });
  }

  if (clientBillIds.length > MAX_DELETE_IDS) {
    return errorResponse(`Delete at most ${MAX_DELETE_IDS} bills at a time.`, 400);
  }

  const membership = await getUserHouseholdId(env, user.id, authToken);
  if (membership.error) return membership.error;
  const householdId = membership.householdId;

  // delete_bills() (supabase/schema.sql) removes the rows and records the
  // deletions in one transaction, so other devices and the partner find out.
  const response = await supabaseFetch(env, "/rest/v1/rpc/delete_bills", {
    method: "POST",
    headers: { Authorization: `Bearer ${authToken}` },
    body: JSON.stringify({ p_client_bill_ids: clientBillIds })
  });

  if (!response.ok) {
    return errorResponse(await response.text(), response.status);
  }

  const deletedRows = await response.json().catch(() => []);
  const authorById = new Map((Array.isArray(deletedRows) ? deletedRows : [])
    .map((row) => [row.deleted_client_bill_id, row.author_id]));

  // Remove stored scans for every requested bill — including ones uploaded
  // on this device but never synced, which live under the caller's own path.
  await purgeStoragePaths(env, clientBillIds.flatMap((id) => documentPathsFor({
    clientBillId: id,
    authorId: authorById.get(id) || user.id,
    legacyKeys: [householdId, user.id, authorById.get(id)]
  })));

  return jsonResponse({ ok: true, deleted: authorById.size });
}

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;
const MAX_DELETE_IDS = 500;
const DELETION_LOOKBACK_DAYS = 180;

function validateConfig(env) {
  if (!getSupabaseAnonKey(env)) {
    return errorResponse("Cloud sync is not configured. Add VITE_SUPABASE_ANON_KEY as a Cloudflare Pages secret.", 500);
  }
  return null;
}

function unauthorized() {
  return errorResponse("Sign in to sync your bills.", 401);
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value || "");
}

function supabaseFetch(env, path, options = {}) {
  const supabaseUrl = getSupabaseUrl(env).replace(/\/+$/, "");
  const supabaseAnonKey = getSupabaseAnonKey(env);

  return fetch(`${supabaseUrl}${path}`, {
    ...options,
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${supabaseAnonKey}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
}

function getSupabaseUrl(env) {
  return env.VITE_SUPABASE_URL || env.SUPABASE_URL || DEFAULT_SUPABASE_URL;
}

function getSupabaseAnonKey(env) {
  return env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || "";
}

function serviceKey(env) { return env.SUPABASE_SERVICE_ROLE_KEY || ""; }

const DOCUMENT_BUCKET = "bill-documents";

// Best-effort cleanup — never blocks or fails the bill sync itself. The
// client already deletes a bill's document directly (functions/api/documents.js)
// the moment it's marked paid or deleted; this just catches the cases where
// that call never reached the server.
async function purgePaidDocuments(env, rows, userId, householdId) {
  const targets = rows
    .filter((r) => r.status === "paid")
    .flatMap((r) => documentPathsFor({
      clientBillId: r.client_bill_id,
      authorId: r.user_id,
      legacyKeys: [r.household_id, r.user_id, r.app_instance_id, householdId, userId]
    }));
  await purgeStoragePaths(env, targets);
}

// A scan's path is fixed when it's uploaded: users/<bill author id>/<client
// bill id>. The author never changes, so joining or leaving a household no
// longer strands documents (see functions/api/documents.js). Older uploads
// used <household id | user id | app instance id>/<client bill id>; those
// "legacy" paths are cleaned up too, until scripts/migrate-document-paths.mjs
// has moved them.
function documentPathsFor({ clientBillId, authorId, legacyKeys = [] }) {
  if (!clientBillId) return [];
  const paths = new Set();
  if (authorId) paths.add(`users/${authorId}/${clientBillId}`);
  legacyKeys.filter(Boolean).forEach((key) => paths.add(`${key}/${clientBillId}`));
  return Array.from(paths);
}

async function purgeStoragePaths(env, paths) {
  if (!paths.length || !serviceKey(env)) return;
  try {
    await fetch(`${getSupabaseUrl(env).replace(/\/+$/, "")}/storage/v1/object/${DOCUMENT_BUCKET}`, {
      method: "DELETE",
      headers: {
        apikey: serviceKey(env),
        Authorization: `Bearer ${serviceKey(env)}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ prefixes: paths })
    });
  } catch {
    // Ignore — worst case a document lingers until the client's own delete
    // call succeeds, or it's cleaned up on the next sync.
  }
}

async function getSupabaseUser(env, authToken) {
  const response = await supabaseFetch(env, "/auth/v1/user", {
    headers: {
      Authorization: `Bearer ${authToken}`
    }
  });

  if (!response.ok) return null;
  return response.json();
}

function getBearerToken(request) {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

async function syncUserBills(env, rows, userId, authToken, householdId) {
  if (!rows.length) return { synced: 0, prepared: [] };

  // One request to map existing client_bill_id -> { id, user_id }, instead of a
  // per-bill lookup (the old N+1 pattern blew through Workers subrequest limits).
  // In a household we look up across the whole household so a partner's edits
  // update the existing row instead of creating duplicates.
  const existing = await fetchBillIdMap(env, { userId, householdId }, rows, authToken);
  if (existing.error) return existing;

  const prepared = rows.map((row) => {
    const match = existing.map.get(row.client_bill_id);
    const remoteId = match?.id || (isUuid(row.id) ? row.id : crypto.randomUUID());
    return {
      ...row,
      id: remoteId,
      // Preserve the original author on existing rows; new rows are authored by the syncing user.
      user_id: match?.user_id || userId,
      household_id: householdId || null
    };
  });

  const response = await supabaseFetch(env, "/rest/v1/bills", {
    method: "POST",
    headers: {
      Prefer: "resolution=merge-duplicates,return=minimal",
      Authorization: `Bearer ${authToken}`
    },
    body: JSON.stringify(prepared)
  });

  if (!response.ok) {
    return { error: errorResponse(await response.text(), response.status) };
  }

  return { synced: prepared.length, prepared };
}

async function fetchBillIdMap(env, scope, rows, authToken) {
  const clientIds = rows.map((row) => row.client_bill_id).filter(Boolean);
  const map = new Map();
  if (!clientIds.length) return { map };

  const inList = `(${clientIds.map((id) => `"${encodeURIComponent(id)}"`).join(",")})`;
  const filter = scope.householdId
    ? `household_id=eq.${encodeURIComponent(scope.householdId)}`
    : `user_id=eq.${encodeURIComponent(scope.userId)}`;
  const query = `/rest/v1/bills?${filter}&client_bill_id=in.${inList}&select=id,client_bill_id,user_id`;
  const response = await supabaseFetch(env, query, {
    headers: {
      Authorization: `Bearer ${authToken}`
    }
  });

  if (!response.ok) {
    return { error: errorResponse(await response.text(), response.status) };
  }

  const existingRows = await response.json();
  for (const existing of existingRows) {
    if (existing.client_bill_id) map.set(existing.client_bill_id, { id: existing.id, user_id: existing.user_id });
  }
  return { map };
}

// Returns { householdId } (null when the user has no household), or { error }
// if membership couldn't be read. A failed lookup must not be treated as "no
// household": that would write household bills back as personal ones, or
// make a client think its partner's bills were deleted.
async function getUserHouseholdId(env, userId, authToken) {
  const response = await supabaseFetch(env, `/rest/v1/household_members?user_id=eq.${encodeURIComponent(userId)}&select=household_id&limit=1`, {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : {}
  });
  const rows = response.ok ? await response.json().catch(() => null) : null;
  if (!Array.isArray(rows)) {
    return { error: errorResponse("Couldn't check your household right now. Try again shortly.", 503) };
  }
  return { householdId: rows[0]?.household_id || null };
}

// Deletion records the caller can see (their own, and their household's).
// With clientBillIds: just those bills; without: everything recent.
async function fetchDeletions(env, authToken, clientBillIds) {
  let filter;
  if (clientBillIds) {
    const ids = clientBillIds.filter(Boolean);
    if (!ids.length) return { ids: [] };
    filter = `client_bill_id=in.(${ids.map((id) => `"${encodeURIComponent(id)}"`).join(",")})`;
  } else {
    const since = new Date(Date.now() - DELETION_LOOKBACK_DAYS * 86400000).toISOString();
    filter = `deleted_at=gte.${encodeURIComponent(since)}`;
  }
  const response = await supabaseFetch(env, `/rest/v1/bill_deletions?${filter}&select=client_bill_id&limit=10000`, {
    headers: { Authorization: `Bearer ${authToken}` }
  });
  if (!response.ok) return { error: errorResponse(await response.text(), response.status) };
  const rows = await response.json().catch(() => []);
  return { ids: Array.from(new Set(rows.map((row) => row.client_bill_id).filter(Boolean))) };
}

// sync_secret is no longer written: it only served the removed anonymous mode.
// Upserts leave the column untouched on existing rows; new rows store null.
function toSupabaseRow(bill, appInstanceId, userId, householdId) {
  const clientBillId = String(bill.clientBillId || bill.id || crypto.randomUUID());
  return {
    id: isUuid(bill.remoteId) ? bill.remoteId : crypto.randomUUID(),
    client_bill_id: clientBillId,
    app_instance_id: appInstanceId,
    user_id: userId,
    household_id: householdId || null,
    biller: bill.biller,
    amount: bill.amount,
    due_date: bill.dueDate,
    category: bill.category || "other",
    recurrence: bill.recurrence || "once",
    anchor_day: Number.isInteger(bill.anchorDay) ? bill.anchorDay : null,
    series_id: bill.seriesId || null,
    reference: bill.reference || null,
    notes: bill.notes || null,
    file_name: bill.fileName || null,
    // Paid bills never keep a stored document — enforced here regardless of
    // what the client sends, as a second safety net alongside purgePaidDocuments.
    has_document: bill.status === "paid" ? false : Boolean(bill.hasDocument),
    status: bill.status || "unpaid",
    paid_at: bill.paidAt || null,
    payment_notes: bill.paymentNotes || null,
    reschedule_notes: bill.rescheduleNotes || null,
    reminded_for: bill.remindedFor || [],
    ...paymentColumns(bill),
    created_at: bill.createdAt,
    updated_at: new Date().toISOString()
  };
}

// Only clients that know about payment details send them (paymentMethod is
// always present from Phase 2 on). Older cached clients don't, and then the
// columns are left out entirely so their upserts can't wipe saved details.
function paymentColumns(bill) {
  if (!Object.prototype.hasOwnProperty.call(bill, "paymentMethod")) return {};
  return {
    payment_method: PAYMENT_METHODS.has(bill.paymentMethod) ? bill.paymentMethod : "unknown",
    biller_code: cleanBillerCode(bill.billerCode),
    debit_account_label: maskAccountLabel(bill.debitAccountLabel),
    pay_url: cleanPayUrl(bill.payUrl),
    paid_by: cleanPaidBy(bill.paidBy),
    amount_due_now: cleanAmount(bill.amountDueNow),
    amount_paid: bill.status === "paid" ? cleanAmount(bill.amountPaid) : null,
    debit_missed: Boolean(bill.debitMissed)
  };
}

function fromSupabaseRow(row) {
  return {
    id: row.client_bill_id || row.id,
    remoteId: row.id,
    clientBillId: row.client_bill_id || row.id,
    biller: row.biller,
    amount: Number(row.amount),
    dueDate: row.due_date,
    category: row.category || "other",
    recurrence: row.recurrence || "once",
    anchorDay: Number.isInteger(row.anchor_day) ? row.anchor_day : null,
    seriesId: row.series_id || null,
    householdId: row.household_id || null,
    reference: row.reference || "",
    notes: row.notes || "",
    fileName: row.file_name || "",
    hasDocument: Boolean(row.has_document),
    status: row.status || "unpaid",
    paidAt: row.paid_at || "",
    paymentNotes: row.payment_notes || "",
    rescheduleNotes: row.reschedule_notes || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    remindedFor: row.reminded_for || [],
    paymentMethod: row.payment_method || "unknown",
    billerCode: row.biller_code || "",
    debitAccountLabel: row.debit_account_label || "",
    payUrl: row.pay_url || "",
    paidBy: row.paid_by || "",
    amountDueNow: row.amount_due_now === null || row.amount_due_now === undefined ? null : Number(row.amount_due_now),
    amountPaid: row.amount_paid === null || row.amount_paid === undefined ? null : Number(row.amount_paid),
    debitMissed: Boolean(row.debit_missed)
  };
}

/* ---- payment details (Phase 2). Cleaned here as well as in the app, so a
   buggy or old client can't store a full account number or an unsafe link. ---- */
const PAYMENT_METHODS = new Set(["direct_debit", "payto", "card_auto", "bpay", "card_online", "bank_transfer", "other", "unknown"]);

function cleanBillerCode(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 3 && digits.length <= 10 ? digits : null;
}

// Nickname plus at most the last 4 digits, e.g. "CBA Everyday ••4417".
function maskAccountLabel(value) {
  let label = String(value || "").trim().slice(0, 40);
  if (!label) return null;
  const digits = label.replace(/\D/g, "");
  if (digits.length > 4) {
    label = label.replace(/\d/g, "").replace(/[\s\-\/.•*]+$/, "").replace(/\s{2,}/g, " ").trim();
    label = `${label} ••${digits.slice(-4)}`.trim();
  }
  return label || null;
}

function cleanPayUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 500) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function cleanPaidBy(value) {
  const raw = String(value || "").trim();
  return raw === "either" || isUuid(raw) ? raw : null;
}

function cleanAmount(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: jsonHeaders
  });
}

function errorResponse(message, status) {
  return jsonResponse({ error: message }, status);
}
