import { device } from "./harness.mjs";
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };
async function phone({ standalone }) {
  const d = await device("iphone", "tok-gil");
  const w = d.w;
  Object.defineProperty(w.navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1", configurable: true });
  Object.defineProperty(w.navigator, "standalone", { value: standalone, configurable: true });
  let sub = null; const calls = [];
  const pushManager = { getSubscription: async () => sub, subscribe: async (opts) => { calls.push(["subscribe", opts.applicationServerKey.length]); sub = { endpoint: "https://web.push.apple.com/abc", toJSON: () => ({ endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "p".repeat(87), auth: "a".repeat(22) } }), unsubscribe: async () => { sub = null; calls.push(["unsubscribe"]); return true; } }; return sub; } };
  Object.defineProperty(w.navigator, "serviceWorker", { value: { ready: Promise.resolve({ pushManager }), register: async () => ({}) }, configurable: true });
  w.PushManager = function () {};
  w.Notification = { permission: "default", requestPermission: async () => { calls.push(["permission"]); w.Notification.permission = "granted"; return "granted"; } };
  const orig = w.fetch;
  w.fetch = async (path, opts = {}) => {
    const p = String(path);
    if (p.startsWith("/api/push")) { calls.push([opts.method || "GET", p, opts.body ? JSON.parse(opts.body) : null]); return new Response(JSON.stringify(p === "/api/push" && !opts.method ? { publicKey: Buffer.alloc(65, 4).toString("base64url") } : { ok: true }), { status: 200 }); }
    return orig(path, opts);
  };
  return { d, w, calls };
}
const $ = (w, s) => w.document.querySelector(s);

let { d, w, calls } = await phone({ standalone: false });
await d.run("renderPushRow()");
ok(!$(w, "#pushRow").hidden && $(w, "#pushButton").hidden && /Add to Home Screen/.test($(w, "#pushHint").textContent), "iPhone in Safari: explains Add to Home Screen, no button", $(w, "#pushHint").textContent);

({ d, w, calls } = await phone({ standalone: true }));
await d.run("renderPushRow()");
ok($(w, "#pushButton").textContent === "Turn on" && /daily bill reminder/.test($(w, "#pushHint").textContent), "installed app: 'Turn on' offered");
$(w, "#pushButton").click(); await new Promise((r) => setTimeout(r, 150));
ok(calls[0][0] === "permission", "asks permission first, straight from the tap");
ok(calls.some((c) => c[0] === "subscribe" && c[1] === 65) && calls.some((c) => c[0] === "POST" && c[1] === "/api/push" && c[2].subscription.endpoint === "https://web.push.apple.com/abc"), "subscribes with the server key and saves the device");
ok($(w, "#pushButton").textContent === "Turn off" && !$(w, "#pushTestButton").hidden && /Send a test/.test($(w, "#pushHint").textContent), "now shows Turn off + Send a test");
$(w, "#pushTestButton").click(); await new Promise((r) => setTimeout(r, 100));
ok(calls.some((c) => c[1] === "/api/push?test=1"), "Send a test calls the server");
// sign out turns this device's notifications off
await d.run("signOut()");
ok(calls.some((c) => c[0] === "DELETE" && c[1] === "/api/push") && calls.some((c) => c[0] === "unsubscribe"), "signing out removes this device's notifications");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
