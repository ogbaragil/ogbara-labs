// Stores bill scans in a private Supabase Storage bucket instead of the
// browser's IndexedDB, so the document is visible from any device or
// household member, and is deleted server-side the moment a bill is paid
// (see the deletion call from bills.js's onRequestPost).
//
// Storage is accessed with the service-role key only, from here — the
// browser never sees it. A signed-in session is required.
//
// Paths are fixed at upload: users/<bill author id>/<client bill id>. The
// author is read from the bill row the caller can see (RLS), or is the caller
// for a bill that hasn't synced yet, so a request can only reach scans of
// bills in its own account or household. Because the author never changes,
// joining or leaving a household no longer strands documents.
//
// Older uploads used <household id | user id | app instance id>/<client bill
// id>. Those are still found, and moved to the fixed path on first view; run
// scripts/migrate-document-paths.mjs to move the rest in one go.
//
// Viewing (hotfix, 30 Nov): GET ?clientBillId=…&raw=1 streams the scan itself
// from Cleared's own origin, after the same checks. The app turns it into a
// local copy for the viewer. Chrome won't show a PDF framed straight from
// Storage (the storage response forbids framing), so the old signed-URL
// answer (GET without raw=1) is kept only for app versions still cached.
const DEFAULT_SUPABASE_URL = "https://qfjudxzxyvqraogwskwc.supabase.co";
const BUCKET = "bill-documents";
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const SIGNED_URL_TTL_SECONDS = 300;

const jsonHeaders = { "Content-Type": "application/json", "Cache-Control": "no-store" };

export async function onRequestPost({ request, env }) {
  const guard = requireConfig(env);
  if (guard) return guard;

  let formData;
  try {
    formData = await request.formData();
  } catch {
    return errorResponse("The upload could not be read.", 400);
  }

  const clientBillId = sanitizeId(formData.get("clientBillId"));
  const file = formData.get("file");

  if (!clientBillId) return errorResponse("Missing or invalid clientBillId.", 400);
  if (!file || typeof file.arrayBuffer !== "function") return errorResponse("Upload a PDF or photo.", 400);
  if (!file.size) return errorResponse("The uploaded file is empty.", 400);
  if (file.size > MAX_FILE_BYTES) {
    return errorResponse(`File is larger than the ${Math.round(MAX_FILE_BYTES / (1024 * 1024))} MB limit.`, 400);
  }

  const mime = String(file.type || "").toLowerCase();
  const isImage = mime.startsWith("image/");
  const isPdf = mime === "application/pdf";
  if (!isImage && !isPdf) return errorResponse("Only PDF files and bill photos can be stored.", 400);

  const ctx = await resolveContext(request, env);
  if (ctx.error) return ctx.error;
  const bill = await findBill(env, ctx, clientBillId);
  if (bill.error) return bill.error;

  const path = fixedPath(bill.row?.user_id || ctx.userId, clientBillId);
  const bytes = await file.arrayBuffer();

  const upload = await storageFetch(env, `/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": mime,
      "x-upsert": "true"
    },
    body: bytes
  });

  if (!upload.ok) return errorResponse(await safeText(upload), upload.status);

  // A re-scan replaces any copy still sitting at an old-style path.
  await removeObjects(env, legacyPaths(ctx, bill.row, clientBillId));

  return jsonResponse({
    ok: true,
    path,
    mime,
    size: file.size,
    fileName: sanitizeFilename(file.name)
  });
}

export async function onRequestGet({ request, env }) {
  const guard = requireConfig(env);
  if (guard) return guard;

  const url = new URL(request.url);
  const clientBillId = sanitizeId(url.searchParams.get("clientBillId"));
  if (!clientBillId) return errorResponse("Missing or invalid clientBillId.", 400);

  const ctx = await resolveContext(request, env);
  if (ctx.error) return ctx.error;
  const bill = await findBill(env, ctx, clientBillId);
  if (bill.error) return bill.error;

  const signed = await locateDocument(env, ctx, bill.row, clientBillId);
  if (signed.missing) return errorResponse("This document isn't stored, or was already removed.", 404);
  if (signed.error) return signed.error;
  if (url.searchParams.get("raw") !== "1") return jsonResponse({ ok: true, url: signed.url });
  return streamDocument(signed.url);
}

// Signs the scan's fixed path; if it isn't there yet, finds an older upload
// and moves it across. Returns { url } (signed), { missing } or { error }.
async function locateDocument(env, ctx, row, clientBillId) {
  const path = fixedPath(row?.user_id || ctx.userId, clientBillId);
  const signed = await signPath(env, path);
  if (!signed.missing) return signed;
  for (const oldPath of legacyPaths(ctx, row, clientBillId)) {
    const legacy = await signPath(env, oldPath);
    if (legacy.missing) continue;
    if (legacy.error) return legacy;
    const moved = await moveObject(env, oldPath, path);
    return moved ? await signPath(env, path) : legacy;
  }
  return { missing: true };
}

// Fetches the object server-side and returns it from this origin. The type is
// read from the file's first bytes (a PDF is a PDF even if it was stored as
// "octet-stream" or its name lost its extension); anything else is sent as a
// download, never as something the browser might run.
async function streamDocument(signedUrl) {
  let upstream;
  try {
    upstream = await fetch(signedUrl);
  } catch {
    return errorResponse("Couldn't fetch the document right now. Try again shortly.", 502);
  }
  if (upstream.status === 400 || upstream.status === 404) return errorResponse("This document isn't stored, or was already removed.", 404);
  if (!upstream.ok) return errorResponse("Couldn't fetch the document right now. Try again shortly.", 502);
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (bytes.byteLength > MAX_FILE_BYTES) return errorResponse("This document is too large to show.", 413);
  const type = sniffDocumentType(bytes) || "application/octet-stream";
  const extension = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic" }[type] || "bin";
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `${type === "application/octet-stream" ? "attachment" : "inline"}; filename="bill-scan.${extension}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox"
    }
  });
}

function sniffDocumentType(b) {
  const at = (i, ...xs) => xs.every((x, k) => b[i + k] === x);
  const ascii = (i, text) => at(i, ...Array.from(text, (c) => c.charCodeAt(0)));
  // PDFs may have a few junk bytes before the header; look in the first 1 KB.
  const head = Math.min(b.length - 5, 1024);
  for (let i = 0; i <= head; i += 1) if (ascii(i, "%PDF-")) return "application/pdf";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif";
  if (ascii(4, "ftyp") && ["heic", "heix", "hevc", "heif", "mif1", "msf1"].some((brand) => ascii(8, brand))) return "image/heic";
  return null;
}

export async function onRequestDelete({ request, env }) {
  const guard = requireConfig(env);
  if (guard) return guard;

  const payload = await request.json().catch(() => null);
  const clientBillId = sanitizeId(payload?.clientBillId);
  if (!clientBillId) return jsonResponse({ ok: true, deleted: 0 });

  const ctx = await resolveContext(request, env);
  if (ctx.error) return ctx.error;
  const bill = await findBill(env, ctx, clientBillId);
  if (bill.error) return bill.error;

  const paths = [
    fixedPath(bill.row?.user_id || ctx.userId, clientBillId),
    ...legacyPaths(ctx, bill.row, clientBillId)
  ];
  const response = await removeObjects(env, paths);
  if (response && !response.ok) return errorResponse(await safeText(response), response.status);
  return jsonResponse({ ok: true, deleted: 1 });
}

/* ---- scoping (mirrors functions/api/bills.js's identity rules) ---- */
async function resolveContext(request, env) {
  const token = getBearer(request);
  const user = token ? await getUser(env, token) : null;
  if (!user?.id) return { error: errorResponse("Sign in to manage scanned documents.", 401) };

  const response = await fetch(
    `${supabaseUrl(env)}/rest/v1/household_members?user_id=eq.${encodeURIComponent(user.id)}&select=household_id&limit=1`,
    { headers: { apikey: anonKey(env), Authorization: `Bearer ${token}` } }
  );
  const rows = response.ok ? await response.json().catch(() => null) : null;
  if (!Array.isArray(rows)) return { error: errorResponse("Couldn't check your household right now. Try again shortly.", 503) };

  return { token, userId: user.id, householdId: rows[0]?.household_id || null };
}

// The caller's own view of the bill (RLS applies). { row: null } means the
// bill hasn't synced yet — its scan then belongs under the caller's path.
async function findBill(env, ctx, clientBillId) {
  const scope = ctx.householdId
    ? `household_id=eq.${encodeURIComponent(ctx.householdId)}`
    : `user_id=eq.${encodeURIComponent(ctx.userId)}`;
  const response = await fetch(
    `${supabaseUrl(env)}/rest/v1/bills?${scope}&client_bill_id=eq.${encodeURIComponent(clientBillId)}&select=user_id,household_id,app_instance_id&limit=1`,
    { headers: { apikey: anonKey(env), Authorization: `Bearer ${ctx.token}` } }
  );
  const rows = response.ok ? await response.json().catch(() => null) : null;
  if (!Array.isArray(rows)) return { error: errorResponse("Couldn't look up this bill right now. Try again shortly.", 503) };
  return { row: rows[0] || null };
}

function fixedPath(authorId, clientBillId) {
  return `users/${authorId}/${clientBillId}`;
}

// Where an older upload of this bill's scan may still be.
function legacyPaths(ctx, row, clientBillId) {
  const keys = [row?.household_id, row?.user_id, row?.app_instance_id, ctx.householdId, ctx.userId];
  return Array.from(new Set(keys.filter(Boolean))).map((key) => `${key}/${clientBillId}`);
}

async function signPath(env, path) {
  const signed = await storageFetch(env, `/object/sign/${BUCKET}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: SIGNED_URL_TTL_SECONDS })
  });
  if (signed.status === 400 || signed.status === 404) return { missing: true };
  if (!signed.ok) return { error: errorResponse(await safeText(signed), signed.status) };
  const payload = await signed.json().catch(() => null);
  if (!payload?.signedURL) return { error: errorResponse("Could not create a viewing link.", 502) };
  return { url: `${supabaseUrl(env)}/storage/v1${payload.signedURL}` };
}

async function moveObject(env, fromPath, toPath) {
  try {
    const response = await storageFetch(env, "/object/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bucketId: BUCKET, sourceKey: fromPath, destinationKey: toPath })
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function removeObjects(env, paths) {
  if (!paths.length) return null;
  try {
    return await storageFetch(env, `/object/${BUCKET}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: paths })
    });
  } catch {
    return null;
  }
}

async function getUser(env, token) {
  const response = await fetch(`${supabaseUrl(env)}/auth/v1/user`, {
    headers: { apikey: anonKey(env), Authorization: `Bearer ${token}` }
  });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

/* ---- storage access (service role only, never sent to the browser) ---- */
function storageFetch(env, path, options = {}) {
  const key = serviceKey(env);
  return fetch(`${supabaseUrl(env)}/storage/v1${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(options.headers || {})
    }
  });
}

/* ---- shared helpers ---- */
function requireConfig(env) {
  if (!serviceKey(env)) {
    return errorResponse("Document storage is not configured. Add SUPABASE_SERVICE_ROLE_KEY as a Cloudflare Pages secret.", 500);
  }
  return null;
}

function supabaseUrl(env) {
  return (env.VITE_SUPABASE_URL || env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
}
function anonKey(env) { return env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || ""; }
function serviceKey(env) { return env.SUPABASE_SERVICE_ROLE_KEY || ""; }

function getBearer(request) {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

function sanitizeId(value) {
  return String(value || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100);
}

function sanitizeFilename(value) {
  return String(value || "document")
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, "-")
    .slice(0, 160) || "document";
}

async function safeText(response) {
  try { return await response.text(); } catch { return `Storage request failed with status ${response.status}.`; }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: jsonHeaders });
}

function errorResponse(message, status) {
  return jsonResponse({ error: message }, status);
}
