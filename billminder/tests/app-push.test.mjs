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
ok(!$(w, "#pushRow").hidden && $(w, "#pushButton").hidden && $(w, "#pushHint").textContent === "Needs the Home Screen app", "iPhone in Safari: short status, no button", $(w, "#pushHint").textContent);
const info = async (w) => { w.confirmed.length = 0; $(w, '#pushRow .info-btn[data-info="push"]').click(); await new Promise((r) => setTimeout(r, 30)); return w.confirmed.at(-1) || ""; };
ok(/Share, then Add to Home Screen/.test(await info(w)), "…and the 'i' explains Add to Home Screen");

({ d, w, calls } = await phone({ standalone: true }));
await d.run("renderPushRow()");
ok($(w, "#pushButton").textContent === "Turn on" && $(w, "#pushHint").textContent === "Off", "installed app: status 'Off', 'Turn on' offered");
ok(/daily bill reminder/.test(await info(w)) && /Tap Turn on/.test(w.confirmed.at(-1)), "the 'i' explains what it does and how to turn it on");
$(w, "#pushButton").click(); await new Promise((r) => setTimeout(r, 150));
ok(calls[0][0] === "permission", "asks permission first, straight from the tap");
ok(calls.some((c) => c[0] === "subscribe" && c[1] === 65) && calls.some((c) => c[0] === "POST" && c[1] === "/api/push" && c[2].subscription.endpoint === "https://web.push.apple.com/abc"), "subscribes with the server key and saves the device");
ok($(w, "#pushButton").textContent === "Turn off" && !$(w, "#pushTestButton").hidden && $(w, "#pushHint").textContent === "On for this device", "now 'On for this device' with Turn off + Send a test", $(w, "#pushHint").textContent);
ok($(w, "#pushHint").textContent.length <= 30, "the status stays short");
ok(/Send a test/.test(await info(w)) && /email reminders carry on/.test(w.confirmed.at(-1)), "the 'i' now explains testing and turning off");
$(w, "#pushTestButton").click(); await new Promise((r) => setTimeout(r, 100));
ok(calls.some((c) => c[1] === "/api/push?test=1") && $(w, "#pushHint").textContent === "Test sent", "Send a test calls the server and says 'Test sent'");
// sign out turns this device's notifications off
await d.run("signOut()");
ok(calls.some((c) => c[0] === "DELETE" && c[1] === "/api/push") && calls.some((c) => c[0] === "unsubscribe"), "signing out removes this device's notifications");
// a failure is explained in a dialog, not crammed into the row
({ d, w, calls } = await phone({ standalone: true }));
w.Notification.requestPermission = async () => { w.Notification.permission = "denied"; return "denied"; };
await d.run("renderPushRow()"); w.confirmed.length = 0;
$(w, "#pushButton").click(); await new Promise((r) => setTimeout(r, 150));
ok(/blocked for Cleared/.test(w.confirmed.at(-1) || "") && $(w, "#pushHint").textContent === "Blocked in settings", "permission refused: dialog explains, row says 'Blocked in settings'", $(w, "#pushHint").textContent);
ok(/Allow them in your phone or browser settings/.test(await info(w)), "and the 'i' says how to allow them");
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
