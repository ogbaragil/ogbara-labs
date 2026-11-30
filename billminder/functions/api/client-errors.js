// Receives unexpected errors from the app (js/errors.js) and stores them in
// client_errors for 30 days. Signed-in users only; at most 50 a day each.
// To read them: select * from client_errors order by created_at desc limit 50;
const DEFAULT_SUPABASE_URL = "https://qfjudxzxyvqraogwskwc.supabase.co";
const DAILY_LIMIT = 50;

export async function onRequestPost({ request, env }) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!key) return new Response(null, { status: 204 });
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return new Response(null, { status: 401 });

  const base = (env.VITE_SUPABASE_URL || env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
  const userResp = await fetch(`${base}/auth/v1/user`, { headers: { apikey: env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || "", Authorization: `Bearer ${token}` } });
  const user = userResp.ok ? await userResp.json().catch(() => null) : null;
  if (!user?.id) return new Response(null, { status: 401 });

  const svc = (path, options = {}) => fetch(`${base}${path}`, { ...options, headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(options.headers || {}) } });
  const since = new Date(Date.now() - 86400000).toISOString();
  const recent = await svc(`/rest/v1/client_errors?user_id=eq.${encodeURIComponent(user.id)}&created_at=gte.${encodeURIComponent(since)}&select=id&limit=${DAILY_LIMIT}`);
  const rows = recent.ok ? await recent.json().catch(() => []) : [];
  if (rows.length >= DAILY_LIMIT) return new Response(null, { status: 204 });

  const payload = await request.json().catch(() => null);
  const clip = (value, n) => String(value || "").slice(0, n);
  await svc("/rest/v1/client_errors", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      user_id: user.id,
      message: clip(payload?.message, 300) || "Unknown error",
      stack: clip(payload?.stack, 2000),
      path: clip(String(payload?.path || "").split("?")[0], 200),
      app_version: clip(payload?.version, 40),
      user_agent: clip(request.headers.get("User-Agent"), 200)
    })
  }).catch(() => {});
  return new Response(null, { status: 204 });
}
