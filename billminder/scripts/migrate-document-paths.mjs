// One-off move of stored bill scans to their fixed paths (Phase 1).
//
// Old uploads live at <household id | user id | app instance id>/<client bill id>.
// New uploads live at users/<bill author id>/<client bill id> (see
// functions/api/documents.js). The app already finds an old upload and moves
// it the first time someone views it; this script moves the rest in one go,
// including scans stranded when someone left a household.
//
// Safe by design:
//   - Dry run by default: prints the plan and changes nothing.
//   - Never deletes anything. Orphans (no matching bill) are only reported.
//   - Only moves an object when exactly one bill matches it AND the object's
//     old prefix is that bill's household, author, app instance, or a household
//     its author belonged to. Ambiguous matches are skipped and reported.
//   - Never overwrites: skips when the destination already exists.
//   - With --apply, writes every move to migrate-document-paths.log.json so it
//     can be reversed.
//
// Usage (Node 18+):
//   SUPABASE_SERVICE_ROLE_KEY=... node scripts/migrate-document-paths.mjs           # dry run
//   SUPABASE_SERVICE_ROLE_KEY=... node scripts/migrate-document-paths.mjs --apply   # do it
// Optional: SUPABASE_URL (defaults to the Cleared project).

import { writeFileSync } from "node:fs";

const SUPABASE_URL = (process.env.SUPABASE_URL || "https://qfjudxzxyvqraogwskwc.supabase.co").replace(/\/+$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const BUCKET = "bill-documents";
const APPLY = process.argv.includes("--apply");

if (!SERVICE_KEY) {
  console.error("Set SUPABASE_SERVICE_ROLE_KEY first.");
  process.exit(1);
}

const headers = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  "Content-Type": "application/json"
};

async function call(path, options = {}) {
  const response = await fetch(`${SUPABASE_URL}${path}`, { ...options, headers: { ...headers, ...(options.headers || {}) } });
  const text = await response.text();
  if (!response.ok) throw new Error(`${options.method || "GET"} ${path} failed: HTTP ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// Every object in the bucket, as full paths.
async function listAll(prefix = "") {
  const files = [];
  for (let offset = 0; ; offset += 1000) {
    const items = await call(`/storage/v1/object/list/${BUCKET}`, {
      method: "POST",
      body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } })
    });
    for (const item of items || []) {
      const full = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null || item.id === undefined) files.push(...await listAll(full)); // a folder
      else files.push(full);
    }
    if (!items || items.length < 1000) break;
  }
  return files;
}

async function restAll(path) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const sep = path.includes("?") ? "&" : "?";
    const batch = await call(`${path}${sep}limit=1000&offset=${offset}`);
    rows.push(...batch);
    if (batch.length < 1000) break;
  }
  return rows;
}

async function main() {
  console.log(`${APPLY ? "APPLYING" : "DRY RUN"} — bucket ${BUCKET} on ${SUPABASE_URL}\n`);

  const files = await listAll();
  const fixed = new Set(files.filter((f) => f.startsWith("users/")));
  const legacy = files.filter((f) => !f.startsWith("users/"));
  console.log(`Objects: ${files.length} total, ${fixed.size} already at fixed paths, ${legacy.length} to check.`);
  if (!legacy.length) { console.log("\nNothing to move."); return; }

  // Bills for the client bill ids in question.
  const parsed = legacy.map((path) => {
    const parts = path.split("/");
    return { path, key: parts.length === 2 ? parts[0] : null, cid: parts.length === 2 ? parts[1] : null };
  });
  const cids = Array.from(new Set(parsed.map((p) => p.cid).filter(Boolean)));
  const bills = [];
  for (let i = 0; i < cids.length; i += 100) {
    const chunk = cids.slice(i, i + 100).map((id) => `"${encodeURIComponent(id)}"`).join(",");
    bills.push(...await restAll(`/rest/v1/bills?client_bill_id=in.(${chunk})&select=client_bill_id,user_id,household_id,app_instance_id&order=id.asc`));
  }
  const billsByCid = new Map();
  bills.forEach((b) => { if (!billsByCid.has(b.client_bill_id)) billsByCid.set(b.client_bill_id, []); billsByCid.get(b.client_bill_id).push(b); });

  // Households each user belongs or belonged to (current members + invite history).
  const members = await restAll("/rest/v1/household_members?select=household_id,user_id&order=household_id.asc");
  const invites = await restAll("/rest/v1/household_invites?select=household_id,inviter_id,accepted_by&order=id.asc");
  const householdsOf = new Map();
  const addHousehold = (userId, householdId) => {
    if (!userId || !householdId) return;
    if (!householdsOf.has(userId)) householdsOf.set(userId, new Set());
    householdsOf.get(userId).add(householdId);
  };
  members.forEach((m) => addHousehold(m.user_id, m.household_id));
  invites.forEach((inv) => { addHousehold(inv.inviter_id, inv.household_id); addHousehold(inv.accepted_by, inv.household_id); });

  const plan = [];
  const report = { orphan: [], ambiguous: [], destinationExists: [], unrecognised: [] };
  for (const item of parsed) {
    if (!item.cid) { report.unrecognised.push(item.path); continue; }
    const matches = (billsByCid.get(item.cid) || []).filter((b) =>
      [b.household_id, b.user_id, b.app_instance_id].includes(item.key) ||
      householdsOf.get(b.user_id)?.has(item.key)
    );
    const authors = Array.from(new Set(matches.map((b) => b.user_id).filter(Boolean)));
    if (!authors.length) { report.orphan.push(item.path); continue; }
    if (authors.length > 1) { report.ambiguous.push(item.path); continue; }
    const destination = `users/${authors[0]}/${item.cid}`;
    if (fixed.has(destination)) { report.destinationExists.push(`${item.path} -> ${destination}`); continue; }
    plan.push({ from: item.path, to: destination });
    fixed.add(destination);
  }

  console.log(`\nTo move: ${plan.length}`);
  plan.forEach((m) => console.log(`  ${m.from}  ->  ${m.to}`));
  for (const [label, list] of Object.entries(report)) {
    if (!list.length) continue;
    console.log(`\nSkipped — ${label} (${list.length}):`);
    list.forEach((entry) => console.log(`  ${entry}`));
  }

  if (!APPLY) { console.log("\nDry run only. Re-run with --apply to move the objects above."); return; }

  const done = [];
  for (const move of plan) {
    try {
      await call("/storage/v1/object/move", {
        method: "POST",
        body: JSON.stringify({ bucketId: BUCKET, sourceKey: move.from, destinationKey: move.to })
      });
      done.push({ ...move, movedAt: new Date().toISOString() });
      console.log(`moved  ${move.from}`);
    } catch (err) {
      console.log(`FAILED ${move.from}: ${err.message}`);
    }
  }
  writeFileSync("migrate-document-paths.log.json", JSON.stringify(done, null, 2));
  console.log(`\nMoved ${done.length} of ${plan.length}. Log written to migrate-document-paths.log.json.`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
