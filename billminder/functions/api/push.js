// Phone notifications (Phase 3 step 8).
//   GET    /api/push         -> { publicKey }       the server's VAPID public key
//   POST   /api/push         { subscription }       turn notifications on for this device
//   DELETE /api/push         { endpoint }           turn them off for this device
//   POST   /api/push?test=1  { endpoint }           send a test notification to this device
// Signed-in users only. The key pair is created automatically the first time
// (see worker/webpush.js) and kept where only the server can read it.
import { ensureVapidKeys, isAllowedEndpoint, sendPush, vapidSubject } from "../../worker/webpush.js";

const DEFAULT_SUPABASE_URL = "https://qfjudxzxyvqraogwskwc.supabase.co";

export async function onRequestGet({ request, env }) {
  const user = await requireUser(env, request);
  if (user.error) return user.error;
  try {
    const keys = await ensureVapidKeys((path, options) => svc(env, path, options));
    return json({ publicKey: keys.publicKey });
  } catch {
    return json({ error: "Notifications aren't available right now." }, 503);
  }
}

export async function onRequestPost({ request, env }) {
  const user = await requireUser(env, request);
  if (user.error) return user.error;
  const payload = await request.json().catch(() => null);

  if (new URL(request.url).searchParams.get("test") === "1") {
    return sendTest(env, user.id, String(payload?.endpoint || ""));
  }

  const sub = payload?.subscription || {};
  const endpoint = String(sub.endpoint || "");
  const p256dh = String(sub.keys?.p256dh || "");
  const auth = String(sub.keys?.auth || "");
  if (!isAllowedEndpoint(endpoint) || !/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) {
    return json({ error: "That notification subscription isn't valid." }, 400);
  }

  // A device belongs to whoever signed in on it last.
  await svc(env, `/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  const saved = await svc(env, "/rest/v1/push_subscriptions", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ user_id: user.id, endpoint, p256dh, auth, user_agent: String(request.headers.get("User-Agent") || "").slice(0, 200) })
  });
  if (!saved.ok) return json({ error: "Could not turn on notifications." }, 502);
  return json({ ok: true });
}

export async function onRequestDelete({ request, env }) {
  const user = await requireUser(env, request);
  if (user.error) return user.error;
  const payload = await request.json().catch(() => null);
  const endpoint = String(payload?.endpoint || "");
  if (endpoint) {
    await svc(env, `/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}&user_id=eq.${encodeURIComponent(user.id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  }
  return json({ ok: true });
}

async function sendTest(env, userId, endpoint) {
  const response = await svc(env, `/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}&user_id=eq.${encodeURIComponent(userId)}&select=endpoint,p256dh,auth&limit=1`);
  const rows = response.ok ? await response.json().catch(() => []) : [];
  if (!rows[0]) return json({ error: "Notifications aren't on for this device." }, 404);
  try {
    const keys = await ensureVapidKeys((path, options) => svc(env, path, options));
    const result = await sendPush(rows[0], { title: "Cleared", body: "Notifications are working. Your daily bill reminders will arrive here.", url: "/" }, keys, vapidSubject(env));
    if (result.gone) {
      await svc(env, `/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      return json({ error: "This device's notification permission has expired. Turn notifications on again." }, 410);
    }
    if (!result.ok) return json({ error: `The notification service refused the test (HTTP ${result.status}).` }, 502);
    return json({ ok: true });
  } catch {
    return json({ error: "Could not send a test notification." }, 502);
  }
}

/* ---- helpers (same pattern as the other Pages Functions) ---- */
function supabaseUrl(env) {
  return (env.VITE_SUPABASE_URL || env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
}
function anonKey(env) { return env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || ""; }
function serviceKey(env) { return env.SUPABASE_SERVICE_ROLE_KEY || ""; }

async function requireUser(env, request) {
  if (!serviceKey(env)) return { error: json({ error: "Notifications are not configured." }, 500) };
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return { error: json({ error: "Sign in to manage notifications." }, 401) };
  const response = await fetch(`${supabaseUrl(env)}/auth/v1/user`, { headers: { apikey: anonKey(env), Authorization: `Bearer ${token}` } });
  const user = response.ok ? await response.json().catch(() => null) : null;
  if (!user?.id) return { error: json({ error: "Sign in to manage notifications." }, 401) };
  return { id: user.id };
}

function svc(env, path, options = {}) {
  const key = serviceKey(env);
  return fetch(`${supabaseUrl(env)}${path}`, {
    ...options,
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(options.headers || {}) }
  });
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
