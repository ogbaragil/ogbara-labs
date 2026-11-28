/* Validates the game rules and board layout.
   Extracts the REAL board constants, rule functions (between RULES:BEGIN/END)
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
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("const COLS"));
assert.ok(inline, "found inline game script");

function slice(src, start, end, inclusiveEnd) {
  const a = src.indexOf(start);
  assert.ok(a >= 0, "missing start: " + start);
  const b = src.indexOf(end, a);
  assert.ok(b >= 0, "missing end after: " + start);
  return src.slice(a, inclusiveEnd ? b + end.length : b);
}
const board = slice(inline, "const LADDERS", "const TRANSITIONS", false) + slice(inline, "const TRANSITIONS", "\n", true);
const tiles = slice(inline, "const QUEST_TILES", "\n", true);
const rules = slice(inline, "/* RULES:BEGIN */", "/* RULES:END */", false);
const geo = slice(inline, "const numAt", "const el=", false);
const src = board + tiles + rules + geo +
  "\nmodule.exports = { LADDERS, SNAKES, TRANSITIONS, QUEST_TILES, planMove, landOn, earnsExtraTurn, cellCenter, snakeGeom, snakePoint, numAt };";
const sandbox = { module: { exports: {} }, Math };
vm.runInNewContext(src, sandbox);
const R = sandbox.module.exports;

test("quick start: any roll moves you onto that square", () => {
  for (let r = 1; r <= 6; r++) assert.deepEqual({ ...R.planMove(0, r, "Easy") }, { kind: "enter", target: r });
});

test("classic start: only a 6 gets you on, and it places you on square 1", () => {
  for (let r = 1; r <= 5; r++) assert.equal(R.planMove(0, r, "Hard").kind, "locked");
  assert.deepEqual({ ...R.planMove(0, 6, "Hard") }, { kind: "enter", target: 1 });
  assert.equal(R.earnsExtraTurn(6, false), true, "…and the 6 still earns another roll");
});

test("normal moves add the roll; you need an exact roll to land on 100", () => {
  assert.deepEqual({ ...R.planMove(10, 4, "Easy") }, { kind: "move", target: 14 });
  assert.deepEqual({ ...R.planMove(94, 6, "Hard") }, { kind: "move", target: 100 });
  const o = R.planMove(97, 5, "Easy");
  assert.equal(o.kind, "overshoot"); assert.equal(o.target, 97); assert.equal(o.need, 3);
});

test("ladders always go up, snakes always go down, and nothing chains", () => {
  for (const [f, t] of Object.entries(R.LADDERS)) {
    const l = R.landOn(+f); assert.equal(l.dir, "ladder"); assert.equal(l.final, t); assert.ok(t > +f);
  }
  for (const [f, t] of Object.entries(R.SNAKES)) {
    const l = R.landOn(+f); assert.equal(l.dir, "snake"); assert.equal(l.final, t); assert.ok(t < +f);
  }
  for (const t of Object.values(R.TRANSITIONS)) assert.equal(R.TRANSITIONS[t], undefined, "an end square is never another start");
  assert.equal(R.landOn(50).dir, null); assert.equal(R.landOn(50).final, 50);
});

test("a 6 earns another roll, unless a snake or ladder moved you", () => {
  assert.equal(R.earnsExtraTurn(6, false), true);
  assert.equal(R.earnsExtraTurn(6, true), false);
  for (let r = 1; r <= 5; r++) assert.equal(R.earnsExtraTurn(r, false), false);
});

test("board numbering is a proper boustrophedon 1..100", () => {
  const seen = new Set();
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) seen.add(R.numAt(r, c));
  assert.equal(seen.size, 100);
  assert.equal(R.numAt(9, 0), 1); assert.equal(R.numAt(9, 9), 10); assert.equal(R.numAt(8, 9), 11); assert.equal(R.numAt(0, 0), 100);
});

test("heart squares are unique, never a snake/ladder end, and never hidden under the art", () => {
  assert.equal(new Set(R.QUEST_TILES).size, R.QUEST_TILES.length);
  const ends = new Set([...Object.keys(R.TRANSITIONS).map(Number), ...Object.values(R.TRANSITIONS)]);
  const pts = [];
  for (const [f, t] of Object.entries(R.LADDERS)) {
    const a = R.cellCenter(+f), b = R.cellCenter(t);
    for (let i = 0; i <= 100; i++) pts.push({ x: a.x + (b.x - a.x) * i / 100, y: a.y + (b.y - a.y) * i / 100 });
  }
  for (const f of Object.keys(R.SNAKES)) { const g = R.snakeGeom(f); for (let i = 0; i <= 200; i++) pts.push(R.snakePoint(g, i / 200)); }
  for (const n of R.QUEST_TILES) {
    assert.ok(n > 1 && n < 100, n + " is on the board");
    assert.ok(!ends.has(n), n + " is not a snake/ladder end");
    const c = R.cellCenter(n);
    const d = Math.min(...pts.map((p) => Math.hypot(p.x - c.x, p.y - c.y)));
    assert.ok(d > 4, `heart ${n} is clear of the art (nearest path ${d.toFixed(1)}% away)`);
  }
});

test("the snake ride path starts at the head square and ends at the tail square", () => {
  for (const [f, t] of Object.entries(R.SNAKES)) {
    const g = R.snakeGeom(f), a = R.cellCenter(+f), b = R.cellCenter(t);
    const p0 = R.snakePoint(g, 0), p1 = R.snakePoint(g, 1);
    assert.ok(Math.hypot(p0.x - a.x, p0.y - a.y) < 1e-9 && Math.hypot(p1.x - b.x, p1.y - b.y) < 1e-9);
  }
});
