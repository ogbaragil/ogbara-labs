// Hotfix (30 Nov): scans are shown from Cleared's own origin. The documents
// function streams the file (raw=1) after the usual checks, and the viewer
// shows it from a local copy, choosing PDF vs photo from the file itself.
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { device } from "./harness.mjs";
const root = (process.env.BILLMINDER_ROOT || fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "");
const docs = await import(`${root}/functions/api/documents.js?view`);
let fails = 0; const ok = (c, l, x = "") => { if (!c) fails++; console.log(c ? "PASS" : "FAIL", l, x); };

/* ---------------- server: GET /api/documents?raw=1 ---------------- */
const env = { VITE_SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc-secret", VITE_SUPABASE_URL: "https://x.supabase.co" };
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", PARTNER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", HH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const bytes = (...xs) => new Uint8Array(xs.flatMap((x) => (typeof x === "string" ? Array.from(x, (c) => c.charCodeAt(0)) : x)));
const PDF = bytes("%PDF-1.7\n", "1 0 obj <<>> endobj\n%%EOF");
let world, downloads;
const reset = (w = {}) => { downloads = []; world = { household: HH, bills: [], objects: new Map(), downloadStatus: 200, ...w }; };
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const harnessFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)); const p = u.pathname; const m = opts.method || "GET";
  if (p === "/auth/v1/user") return opts.headers?.Authorization === "Bearer good" ? j({ id: ME }) : j({}, 401);
  if (p === "/rest/v1/household_members") return j(world.household ? [{ household_id: world.household }] : []);
  if (p === "/rest/v1/bills") { const cid = u.searchParams.get("client_bill_id").slice(3); return j(world.bills.filter((b) => b.client_bill_id === cid)); }
  if (p.startsWith("/storage/v1/object/sign/bill-documents/") && m === "POST") {
    const key = decodeURIComponent(p.replace("/storage/v1/object/sign/bill-documents/", ""));
    return world.objects.has(key) ? j({ signedURL: `/object/sign/bill-documents/${key}?token=tok` }) : j({ statusCode: "404" }, 400);
  }
  if (p.startsWith("/storage/v1/object/sign/bill-documents/") && m === "GET") {
    const key = decodeURIComponent(p.replace("/storage/v1/object/sign/bill-documents/", ""));
    downloads.push({ key, headers: opts.headers || {} });
    if (world.downloadStatus !== 200) return new Response("nope", { status: world.downloadStatus });
    if (!world.objects.has(key)) return j({ statusCode: "404" }, 400);
    // Like Supabase Storage: generic type, and framing forbidden.
    return new Response(world.objects.get(key), { headers: { "Content-Type": "application/octet-stream", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" } });
  }
  if (p === "/storage/v1/object/move") { const b = JSON.parse(opts.body); const v = world.objects.get(b.sourceKey); if (!v) return j({}, 400); world.objects.delete(b.sourceKey); world.objects.set(b.destinationKey, v); return j({}); }
  return j({ message: `unmocked ${m} ${p}` }, 500);
};
const get = (q, token = "good") => docs.onRequestGet({ request: new Request(`https://cleared.ogbara.com.au/api/documents?${q}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }), env });
const row = (cid, extra = {}) => ({ client_bill_id: cid, user_id: ME, household_id: HH, app_instance_id: null, ...extra });

console.log("--- server");
reset({ bills: [row("optus")], objects: new Map([[`users/${ME}/optus`, PDF]]) });
let r = await get("clientBillId=optus&raw=1");
let body = new Uint8Array(await r.arrayBuffer());
ok(r.status === 200 && r.headers.get("Content-Type") === "application/pdf", "PDF stored as generic data comes back as application/pdf", r.headers.get("Content-Type"));
ok(body.length === PDF.length && body.every((x, i) => x === PDF[i]), "the bytes are the stored file, unchanged");
ok(!r.headers.get("X-Frame-Options") && r.headers.get("Cache-Control") === "private, no-store" && r.headers.get("X-Content-Type-Options") === "nosniff", "storage's framing block isn't passed on; never cached; no sniffing");
ok(/^inline; filename="bill-scan\.pdf"$/.test(r.headers.get("Content-Disposition")), "shown inline", r.headers.get("Content-Disposition"));
ok(downloads.length === 1 && !JSON.stringify(downloads[0].headers).includes("svc-secret"), "the download uses the short-lived signed link, never the service key");
r = await get("clientBillId=optus");
ok(r.status === 200 && (await r.json()).url.includes("token=tok"), "without raw=1 the old answer (a signed link) still works for cached app versions");

const types = [
  ["pdf-with-junk", bytes([0xef, 0xbb, 0xbf, 0x0a]), "%PDF-1.4 x"], "application/pdf",
  ["jpeg", bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])], "image/jpeg",
  ["png", bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])], "image/png",
  ["webp", bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ")], "image/webp",
  ["heic", bytes([0, 0, 0, 0x18], "ftypheic", [0, 0])], "image/heic",
  ["html", bytes("<html><script>alert(1)</script>")], "application/octet-stream"
];
for (let i = 0; i < types.length; i += 2) {
  const [name, ...parts] = types[i]; const want = types[i + 1];
  const data = parts.length > 1 ? new Uint8Array([...parts[0], ...bytes(parts[1])]) : parts[0];
  reset({ bills: [row(name)], objects: new Map([[`users/${ME}/${name}`, data]]) });
  r = await get(`clientBillId=${name}&raw=1`);
  ok(r.headers.get("Content-Type") === want, `${name} is sent as ${want}`, r.headers.get("Content-Type"));
}
ok(r.headers.get("Content-Disposition").startsWith("attachment") && r.headers.get("Content-Security-Policy").includes("sandbox"), "anything unrecognised is a download only, never run as a page");

reset({ bills: [row("p1", { user_id: PARTNER })], objects: new Map([[`users/${PARTNER}/p1`, PDF]]) });
r = await get("clientBillId=p1&raw=1");
ok(r.status === 200 && r.headers.get("Content-Type") === "application/pdf", "a household member can view the partner's scan");
reset({ household: null, bills: [], objects: new Map([[`users/${PARTNER}/p1`, PDF]]) });
r = await get("clientBillId=p1&raw=1");
ok(r.status === 404 && downloads.length === 0, "no visible bill: can't reach someone else's scan, and nothing is downloaded", r.status);
r = await get("clientBillId=p1&raw=1", "");
ok(r.status === 401, "signed out: refused");
r = await get("clientBillId=p1&raw=1", "bad");
ok(r.status === 401, "bad session: refused");
reset({ bills: [row("paid1")], objects: new Map() });
r = await get("clientBillId=paid1&raw=1");
ok(r.status === 404, "scan already deleted (bill paid): 404");
reset({ household: null, bills: [row("old1")], objects: new Map([[`${HH}/old1`, PDF]]) });
r = await get("clientBillId=old1&raw=1");
ok(r.status === 200 && world.objects.has(`users/${ME}/old1`) && !world.objects.has(`${HH}/old1`), "an old-style upload is moved to the fixed path and shown");
reset({ bills: [row("optus")], objects: new Map([[`users/${ME}/optus`, PDF]]), downloadStatus: 500 });
r = await get("clientBillId=optus&raw=1");
ok(r.status === 502 && !(await r.text()).includes("svc-secret"), "storage failure: a clean 502, nothing leaked");

/* ---------------- app: the viewer ---------------- */
console.log("--- app viewer");
globalThis.fetch = harnessFetch; // the simulated devices use the harness's own Supabase stand-in
const d = await device("gil", "tok-gil");
const { w } = d; const doc = w.document;
const made = [], revoked = [];
w.URL.createObjectURL = (blob) => { const u = `blob:https://cleared.ogbara.com.au/${made.length}`; made.push({ u, blob }); return u; };
w.URL.revokeObjectURL = (u) => revoked.push(u);
const replies = []; const seen = [];
const orig = w.fetch;
w.fetch = async (path, opts = {}) => {
  if (String(path).startsWith("/api/documents")) {
    seen.push({ path: String(path), auth: opts.headers?.Authorization });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    if (next.wait) await next.wait;
    return { ok: next.status === 200, status: next.status, blob: async () => new w.Blob([next.data || "x"], { type: next.type || "" }), json: async () => ({}) };
  }
  return orig(path, opts);
};
const bill = (o) => d.run(`(() => { const b = normalizeBill(${JSON.stringify({ id: "b" + Math.random(), clientBillId: "c" + Math.random(), biller: "Optus", amount: 75, dueDate: "2026-12-08", hasDocument: true, ...o })}); state.bills.push(b); return b; })()`);
const open = async (b) => { await d.run(`openDocumentViewer(state.bills.find((x) => x.id === ${JSON.stringify(b.id)}))`); };
const shown = () => (doc.querySelector("#docViewerBody .doc-panel") ? "PANEL" : doc.querySelector("#docViewerBody iframe, #docViewerBody img")?.tagName) || doc.querySelector("#docViewerBody").textContent.trim();

let b1 = bill({ fileName: "62380393686_000608222247_P_20261124.pdf" });
replies.push({ status: 200, type: "application/pdf", data: "%PDF-1.7" });
await open(b1);
ok(shown() === "PANEL" && !doc.querySelector("#docViewerBody iframe, #docViewerBody object, #docViewerBody embed"), "Gilbert's Optus PDF shows a panel, with no inline preview to break");
const panel = doc.querySelector("#docViewerBody .doc-panel");
ok(panel.querySelector(".doc-panel-name").textContent === "62380393686_000608222247_P_20261124.pdf" && /PDF scan · \d+ KB/.test(panel.querySelector(".doc-panel-meta").textContent) && /Open full screen/.test(panel.querySelector(".doc-panel-hint").textContent), "panel shows the file name, type and size, and how to view it", panel.textContent.replace(/\s+/g, " ").trim());
ok(doc.querySelector("#docViewerTitle").textContent === "Optus scan", "the viewer is titled by biller; the long file name sits in the panel");
const full = panel.querySelector('a[target="_blank"]');
ok(full?.textContent === "Open full screen" && full.getAttribute("href").startsWith("blob:") && full.classList.contains("primary"), "Open full screen is the main button and opens the local copy");
ok(seen[0].path.includes("raw=1") && seen[0].path.includes(encodeURIComponent(b1.clientBillId)) && seen[0].auth === "Bearer tok-gil", "fetched from Cleared's own server, signed in");
ok(!seen[0].path.includes("syncSecret") && !seen[0].path.includes("appInstanceId"), "no leftover anonymous-mode parameters");
const dl = doc.querySelector("#docViewerBody a[download]");
ok(dl?.getAttribute("download") === "62380393686_000608222247_P_20261124.pdf" && doc.querySelector('#docViewerBody a[target="_blank"]'), "Open full screen and Download are offered");

replies.push({ status: 200, type: "application/pdf" });
await open(bill({ fileName: "" }));
ok(shown() === "PANEL", "a PDF with no file name is still treated as a PDF (it used to show a broken image)");
ok(revoked.includes(made[0].u), "the previous local copy is released when another scan opens");

replies.push({ status: 200, type: "application/octet-stream" });
await open(bill({ fileName: "statement.PDF" }));
ok(shown() === "PANEL" && made.at(-1).blob.type === "application/pdf", "a PDF sent as generic data is treated as a PDF, so full screen opens it as one");

replies.push({ status: 200, type: "image/png" });
await open(bill({ fileName: "photo.jpg" }));
ok(shown() === "IMG" && doc.querySelector('#docViewerBody a[target="_blank"]') && doc.querySelector("#docViewerBody a[download]"), "photos still show inline, with Open full screen and Download");

replies.push({ status: 200, type: "image/heic" });
await open(bill({ fileName: "IMG_0001.HEIC" }));
ok(/can't be shown here/.test(shown()) && doc.querySelector("#docViewerBody a[download]")?.getAttribute("download") === "IMG_0001.heic" && !doc.querySelector('#docViewerBody a[target="_blank"]'), "a format the browser can't show offers a download instead");

replies.push({ status: 404 });
await open(bill({}));
ok(/removed when a bill is marked paid/.test(shown()) && !doc.querySelector("#docViewerRetry"), "a deleted scan says why, with no pointless retry");

replies.push({ status: 500 }, { status: 200, type: "application/pdf" });
const b2 = bill({ fileName: "x.pdf" });
await open(b2);
ok(/Couldn't load/.test(shown()) && doc.querySelector("#docViewerRetry"), "a server hiccup offers Try again");
doc.querySelector("#docViewerRetry").click(); await new Promise((r) => setTimeout(r, 30));
ok(shown() === "PANEL", "Try again loads it");

replies.push(new TypeError("Failed to fetch"));
await open(bill({}));
ok(/Couldn't load|offline/.test(shown()), "network failure is handled, not thrown");

let release; replies.push({ status: 200, type: "application/pdf", wait: new Promise((r) => { release = r; }) });
const slow = bill({ fileName: "slow.pdf" });
const pending = d.run(`openDocumentViewer(state.bills.find((x) => x.id === ${JSON.stringify(slow.id)}))`);
await new Promise((r) => setTimeout(r, 10));
const before = made.length;
d.run("closeDocumentViewer()");
release(); await pending;
ok(made.length === before && doc.querySelector("#docViewerModal").hidden, "closing while loading doesn't reopen or leak a copy");

replies.push({ status: 200, type: "application/pdf" });
await open(bill({ fileName: "last.pdf" }));
const last = made.at(-1).u;
d.run("closeDocumentViewer()");
ok(revoked.includes(last) && doc.querySelector("#docViewerBody").innerHTML === "", "closing the viewer releases the local copy");

console.log("--- page policy");
const csp = readFileSync(`${root}/_headers`, "utf8").match(/Content-Security-Policy: (.*)/)[1];
const dir = (n) => (csp.match(new RegExp(`(?:^|; )${n} ([^;]*)`)) || [])[1] || "";
ok(dir("frame-src").split(" ").includes("blob:") && !dir("frame-src").includes("supabase"), "frames: own site and local copies only", dir("frame-src"));
ok(dir("img-src").split(" ").includes("blob:") && !dir("img-src").includes("supabase"), "images: own site and local copies only", dir("img-src"));
ok(dir("object-src").includes("blob:") && !dir("object-src").includes("*"), "Chrome's PDF viewer allowed for local copies only", dir("object-src"));
ok(dir("script-src") === "'self'" && dir("frame-ancestors") === "'none'", "scripts and framing of Cleared itself unchanged");

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
