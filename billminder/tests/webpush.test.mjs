import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import nodeCrypto from "node:crypto";
const require = createRequire(import.meta.url);
const ece = require("http_ece");
const wp = await import((process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "") + "/worker/webpush.js");
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };

// A "browser" subscription: P-256 key pair + 16-byte auth secret
const ua = nodeCrypto.createECDH("prime256v1"); ua.generateKeys();
const authSecret = nodeCrypto.randomBytes(16);
const sub = { endpoint: "https://web.push.apple.com/QGuQyavXutnMH...", p256dh: wp.base64UrlEncode(ua.getPublicKey()), auth: wp.base64UrlEncode(authSecret) };

for (const msg of ["hi", JSON.stringify({ title: "Cleared", body: "1 bill due today, 1 overdue · Optus, AGL", url: "/?bill=abc" }), "x".repeat(3000)]) {
  const enc = await wp.encryptPayload(msg, sub.p256dh, sub.auth);
  const dec = ece.decrypt(Buffer.from(enc), { version: "aes128gcm", privateKey: ua, authSecret }).toString();
  ok(dec === msg, `reference decryptor recovers a ${msg.length}-byte message`);
}

// VAPID: generate, sign, verify
const keys = await wp.generateVapidKeys();
const header = await wp.vapidAuthorization(sub.endpoint, keys, "mailto:r@ogbara.com.au");
const m = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
ok(m && m[4] === keys.publicKey, "Authorization header has the vapid t=…, k=… form");
const claims = JSON.parse(Buffer.from(m[2], "base64url").toString());
ok(claims.aud === "https://web.push.apple.com" && claims.sub === "mailto:r@ogbara.com.au" && claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 86400, "claims: audience = push service origin, subject, expiry under 24h", JSON.stringify(claims));
const pub = await crypto.subtle.importKey("raw", wp.base64UrlDecode(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, wp.base64UrlDecode(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`));
ok(valid && wp.base64UrlDecode(m[3]).length === 64, "ES256 signature verifies against the public key (64-byte r||s)");
// Node's own JWT-style check using a JWK built from the public key
const jwk = { ...keys.privateJwk }; delete jwk.d;
const verified = nodeCrypto.verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key: nodeCrypto.createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(m[3], "base64url"));
ok(verified, "independent check with Node's crypto also verifies");
ok(wp.isAllowedEndpoint("https://web.push.apple.com/abc") && wp.isAllowedEndpoint("https://fcm.googleapis.com/fcm/send/x") && !wp.isAllowedEndpoint("https://evil.example.com/x") && !wp.isAllowedEndpoint("http://web.push.apple.com/x"), "only known push services (https) are accepted");
ok(wp.vapidSubject({ RESEND_FROM_EMAIL: "Cleared <reminders@ogbara.com.au>" }) === "mailto:reminders@ogbara.com.au", "subject taken from the sender address");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exitCode = fails ? 1 : 0;
