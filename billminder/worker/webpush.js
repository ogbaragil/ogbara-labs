// Web Push for Cleared (Phase 3 step 8), using only the Web Crypto API — no
// dependencies, so it runs unchanged in the reminder Worker and in Pages
// Functions (functions/api/push.js imports this file).
//
//  - Message encryption: RFC 8291 (aes128gcm content encoding, RFC 8188).
//  - Sender identification: VAPID, RFC 8292 (ES256-signed JWT).
//
// The VAPID key pair is created once by ensureVapidKeys() and kept in the
// push_keys table, which only the server (service role) can read. Nobody has
// to create or copy a secret by hand.

const encoder = new TextEncoder();

export function base64UrlEncode(bytes) {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < array.length; i += 1) binary += String.fromCharCode(array[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text) {
  const base64 = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "===".slice((base64.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

async function hmac(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, dataBytes));
}

/* ---------------- VAPID keys ---------------- */

export async function generateVapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: base64UrlEncode(publicRaw), privateJwk };
}

// Returns { publicKey, privateJwk }, creating and storing the pair the first
// time. `svc(path, options)` is a service-role fetch against Supabase.
export async function ensureVapidKeys(svc) {
  const read = async () => {
    const response = await svc("/rest/v1/push_keys?id=eq.1&select=public_key,private_jwk&limit=1");
    if (!response.ok) throw new Error(`Could not read push keys (HTTP ${response.status}).`);
    const rows = await response.json();
    return rows[0] ? { publicKey: rows[0].public_key, privateJwk: rows[0].private_jwk } : null;
  };
  const existing = await read();
  if (existing) return existing;

  const fresh = await generateVapidKeys();
  // If two requests race, only the first insert wins; both then read it back.
  await svc("/rest/v1/push_keys?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({ id: 1, public_key: fresh.publicKey, private_jwk: fresh.privateJwk })
  });
  const stored = await read();
  if (!stored) throw new Error("Could not create push keys.");
  return stored;
}

/* ---------------- VAPID header (RFC 8292) ---------------- */

export async function vapidAuthorization(endpoint, keys, subject) {
  const audience = new URL(endpoint).origin;
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(encoder.encode(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: subject
  })));
  const signingInput = `${header}.${claims}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  // Web Crypto returns the raw r||s signature that JWT ES256 expects.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(signingInput)));
  return `vapid t=${signingInput}.${base64UrlEncode(signature)}, k=${keys.publicKey}`;
}

/* ---------------- Payload encryption (RFC 8291) ---------------- */

export async function encryptPayload(plaintext, p256dh, authSecret) {
  const uaPublic = base64UrlDecode(p256dh);   // 65-byte uncompressed P-256 point
  const auth = base64UrlDecode(authSecret);   // 16 bytes
  if (uaPublic.length !== 65 || auth.length < 16) throw new Error("Invalid subscription keys.");

  const asKeys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeys.privateKey, 256));

  // IKM = HKDF(auth, ecdh, "WebPush: info" || 0 || ua_public || as_public, 32)
  const prkKey = await hmac(auth, ecdhSecret);
  const keyInfo = concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1]));
  const ikm = await hmac(prkKey, keyInfo);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(encoder.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(encoder.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  // One record: the message, then the 0x02 "last record" delimiter.
  const record = concat(encoder.encode(plaintext), new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, record));

  const recordSize = new Uint8Array([0, 0, 0x10, 0]); // 4096, big-endian
  const header = concat(salt, recordSize, new Uint8Array([asPublic.length]), asPublic);
  return concat(header, ciphertext);
}

/* ---------------- Sending ---------------- */

// Push services Cleared will deliver to. Subscriptions pointing anywhere
// else are refused, so the server never posts to an arbitrary address.
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export function isAllowedEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

// Returns { ok, gone, status }. gone = the subscription no longer exists
// (the user turned notifications off or removed the app) and should be deleted.
export async function sendPush(subscription, message, keys, subject) {
  if (!isAllowedEndpoint(subscription.endpoint)) return { ok: false, gone: true, status: 0 };
  const body = await encryptPayload(JSON.stringify(message), subscription.p256dh, subscription.auth);
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidAuthorization(subscription.endpoint, keys, subject),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
      Urgency: "normal"
    },
    body
  });
  return { ok: response.ok, gone: response.status === 404 || response.status === 410, status: response.status };
}

export function vapidSubject(env) {
  const from = String(env.RESEND_FROM_EMAIL || "");
  const address = (from.match(/<([^>]+)>/) || [null, from])[1].trim();
  return /^[^\s@]+@[^\s@]+$/.test(address) ? `mailto:${address}` : String(env.APP_URL || "https://cleared.ogbara.com.au");
}
