/* Validates Super Snakes' rules, quests and board layout.
   Extracts the REAL constants, quest deck, rule functions (RULES:BEGIN/END)
   and board geometry from index.html and runs them in a sandbox (no DOM).
   Run: node --test tests/*.test.js
*/
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("const SNAKES"));
assert.ok(inline, "found inline game script");
function slice(start, end, inclusive) {
  const a = inline.indexOf(start); assert.ok(a >= 0, "missing start: " + start);
  const b = inline.indexOf(end, a); assert.ok(b >= 0, "missing end after: " + start);
  return inline.slice(a, inclusive ? b + end.length : b);
}
const src = [
  slice("const BOARD_SIZE", "/* Star tiles", false),
  slice("const QUEST_TILES", "\n", true),
  slice("const QUESTS = [", "return QUESTS[_qLast];\n};", true),
  slice("const clampToBoard", "\n", true),
  slice("/* RULES:BEGIN */", "/* RULES:END */", false),
  slice("const numAt", "const SNAKE_SKINS", false),
  "\nmodule.exports = { SNAKES, LADDERS, QUEST_TILES, QUESTS, randomQuest, planMove, landOn, questOutcome, championAfter, numAt, cellCenter, cubic, snakeGeom };",
].join("\n");
const sandbox = { module: { exports: {} }, Math };
vm.runInNewContext(src, sandbox);
const R = sandbox.module.exports;

test("a roll moves you forward; a boost adds one; overshooting 100 keeps you put", () => {
  assert.deepEqual({ ...R.planMove(1, 4, false) }, { kind: "move", target: 5, amount: 4 });
  assert.deepEqual({ ...R.planMove(10, 4, true) }, { kind: "move", target: 15, amount: 5 });
  assert.equal(R.planMove(95, 5, false).target, 100);
  const o = R.planMove(97, 4, false); assert.equal(o.kind, "overshoot"); assert.equal(o.target, 97); assert.equal(o.need, 3);
  assert.equal(R.planMove(95, 5, true).kind, "overshoot", "a boost can overshoot too");
});

test("ladders lift, snakes drop, and a shield softens the drop by 2 (never above the head)", () => {
  for (const [f, t] of Object.entries(R.LADDERS)) { const l = R.landOn(+f, true); assert.equal(l.dir, "ladder"); assert.equal(l.final, t); assert.equal(l.shieldUsed, false); }
  for (const [f, t] of Object.entries(R.SNAKES)) {
    assert.equal(R.landOn(+f, false).final, t);
    const s = R.landOn(+f, true); assert.equal(s.shieldUsed, true); assert.equal(s.final, Math.min(+f, t + 2));
  }
  assert.equal(R.landOn(50 + 4, true).dir, null);
});

test("quest outcomes: bonus, everyone-moves, boost, shield, stay — clamped to the board", () => {
  const base = [10, 20, 99, 1];
  const q = (type, amount) => R.questOutcome({ type, amount }, 0, base);
  assert.deepEqual([...q("bonus", 2).positions], [12, 20, 99, 1]);
  assert.deepEqual([...q("allBonus").positions], [11, 21, 100, 2]);
  assert.equal(q("nextTurnBoost").boost, true);
  assert.equal(q("snakeShield").shield, true);
  assert.deepEqual([...q("stay").positions], base);
  assert.deepEqual(base, [10, 20, 99, 1], "input is not mutated");
});

test("championAfter: the quest-doer wins if they reach 100, otherwise anyone who did", () => {
  assert.equal(R.championAfter(0, [100, 100, 3]), 0);
  assert.equal(R.championAfter(0, [50, 100, 3]), 1);
  assert.equal(R.championAfter(0, [50, 60, 3]), null);
});

test("every quest is complete and uses a known reward type", () => {
  const TYPES = new Set(["bonus", "allBonus", "nextTurnBoost", "snakeShield", "stay"]);
  assert.ok(R.QUESTS.length >= 20);
  for (const q of R.QUESTS) {
    for (const k of ["title", "text", "easy", "reward"]) assert.ok(typeof q[k] === "string" && q[k].trim(), q.title + " has " + k);
    assert.ok(TYPES.has(q.type), q.title + " type " + q.type);
    if (q.type === "bonus") assert.ok(q.amount >= 1);
  }
});

test("quest deck shows every quest once per cycle, with no repeat across the seam", () => {
  const n = R.QUESTS.length, first = [], second = [];
  for (let i = 0; i < n; i++) first.push(R.randomQuest());
  for (let i = 0; i < n; i++) second.push(R.randomQuest());
  assert.equal(new Set(first).size, n); assert.equal(new Set(second).size, n);
  assert.notEqual(first[n - 1], second[0]);
});

test("board: numbering, no chained jumps, and stars are clear of every end and of the drawn art", () => {
  const seen = new Set(); for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) seen.add(R.numAt(r, c));
  assert.equal(seen.size, 100); assert.equal(R.numAt(9, 0), 1); assert.equal(R.numAt(0, 0), 100);
  const all = { ...R.LADDERS, ...R.SNAKES };
  for (const t of Object.values(all)) assert.equal(all[t], undefined, "end square " + t + " is not another start");
  const ends = new Set([...Object.keys(all).map(Number), ...Object.values(all)]);
  const pts = [];
  for (const [f, t] of Object.entries(R.LADDERS)) { const a = R.cellCenter(+f), b = R.cellCenter(t); for (let i = 0; i <= 100; i++) pts.push({ x: a.x + (b.x - a.x) * i / 100, y: a.y + (b.y - a.y) * i / 100 }); }
  for (const f of Object.keys(R.SNAKES)) { const g = R.snakeGeom(f); for (let i = 0; i <= 200; i++) pts.push(R.cubic(g.a, g.c1, g.c2, g.b, i / 200)); }
  for (const n of R.QUEST_TILES) {
    assert.ok(n > 1 && n < 100 && !ends.has(n), n + " is a plain square");
    const c = R.cellCenter(n), d = Math.min(...pts.map((p) => Math.hypot(p.x - c.x, p.y - c.y)));
    assert.ok(d > 4, `star ${n} is clear of the art (nearest ${d.toFixed(1)}%)`);
  }
});
