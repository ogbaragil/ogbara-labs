// Runs every *.test.mjs in this folder, one process each, and fails if any
// suite fails. Usage (from billminder/tests):  npm install && npm test
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const suites = readdirSync(dir).filter((f) => f.endsWith(".test.mjs")).sort();
let failed = 0, checks = 0;
for (const suite of suites) {
  const result = spawnSync(process.execPath, [suite], { cwd: dir, encoding: "utf8", env: process.env });
  const out = `${result.stdout || ""}${result.stderr || ""}`;
  const passed = (out.match(/^PASS /gm) || []).length;
  const failedLines = out.split("\n").filter((l) => l.startsWith("FAIL "));
  checks += passed + failedLines.length;
  const ok = result.status === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${suite.padEnd(28)} ${passed} passed${failedLines.length ? `, ${failedLines.length} failed` : ""}`);
  if (!ok) console.log(failedLines.length ? failedLines.map((l) => `       ${l}`).join("\n") : out.split("\n").slice(-15).map((l) => `       ${l}`).join("\n"));
}
console.log(`\n${suites.length} suites, ${checks} checks, ${failed} failed suite(s)`);
process.exit(failed ? 1 : 0);
