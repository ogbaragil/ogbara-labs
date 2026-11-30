const DEFAULT_SUPABASE_URL = "https://qfjudxzxyvqraogwskwc.supabase.co";

export async function onRequestPost({ request, env }) {
  if (!serviceKey(env)) {
    return json({ error: "Household sync is not configured. Add SUPABASE_SERVICE_ROLE_KEY as a Cloudflare Pages secret." }, 500);
  }
  const token = getBearer(request);
  const user = token ? await getUser(env, token) : null;
  if (!user) return json({ error: "Sign in to accept an invitation." }, 401);

  const payload = await request.json().catch(() => null);
  const inviteToken = String(payload?.token || "").trim();
  if (!inviteToken) return json({ error: "Missing invite token." }, 400);

  // Joining, pooling both members' bills and marking the invite accepted all
  // happen in one transaction in accept_household_invite() (supabase/schema.sql).
  const response = await fetch(`${supabaseUrl(env)}/rest/v1/rpc/accept_household_invite`, {
    method: "POST",
    headers: { apikey: anonKey(env), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_token: inviteToken })
  });
  const result = response.ok ? await response.json().catch(() => null) : null;
  if (!result) return json({ error: "Could not accept the invitation. Try again shortly." }, 502);

  const failures = {
    invalid: ["This invitation is no longer valid.", 400],
    wrong_email: ["This invitation was sent to a different email address.", 403],
    already_member: ["You're already linked to a household. Leave it first to join another.", 400],
    unauthenticated: ["Sign in to accept an invitation.", 401]
  };
  if (!result.ok) {
    const [message, status] = failures[result.error] || ["Could not accept the invitation.", 400];
    return json({ error: message }, status);
  }

  const household = await currentHousehold(env, user.id);
  return json({ ok: true, household });
}

async function currentHousehold(env, userId) {
  const membership = await membershipOf(env, userId);
  if (!membership) return null;
  const response = await svc(env, `/rest/v1/household_members?household_id=eq.${encodeURIComponent(membership.household_id)}&select=user_id,email,role`);
  const members = response.ok ? await response.json() : [];
  return { id: membership.household_id, members: members.map((m) => ({ userId: m.user_id, email: m.email, role: m.role })) };
}

async function membershipOf(env, userId) {
  const response = await svc(env, `/rest/v1/household_members?user_id=eq.${encodeURIComponent(userId)}&select=household_id&limit=1`);
  if (!response.ok) return null;
  const rows = await response.json().catch(() => []);
  return rows[0] || null;
}

function supabaseUrl(env) {
  return (env.VITE_SUPABASE_URL || env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
}
function anonKey(env) { return env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || ""; }
function serviceKey(env) { return env.SUPABASE_SERVICE_ROLE_KEY || ""; }

async function getUser(env, token) {
  const response = await fetch(`${supabaseUrl(env)}/auth/v1/user`, {
    headers: { apikey: anonKey(env), Authorization: `Bearer ${token}` }
  });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

function svc(env, path, options = {}) {
  const key = serviceKey(env);
  return fetch(`${supabaseUrl(env)}${path}`, {
    ...options,
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(options.headers || {}) }
  });
}

function getBearer(request) {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}
