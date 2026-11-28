// Rules check for public/engine.js: perft (counts every legal move sequence to a fixed depth)
// on standard test positions, compared with published values, plus the draw rules.
// If any number is off, a rule (castling, en passant, promotion, pins, check) is broken.
// Run from the checkmate folder:  node tools/perft-test.js
"use strict";
const path = require("path");
require(path.join(__dirname, "../public/engine.js"));
const CM = globalThis.CM;

function perft(s, d) {
  if (d === 0) return 1;
  const ms = CM.legal(s);
  if (d === 1) return ms.length;
  let n = 0;
  for (const m of ms) { const u = CM.make(s, m); n += perft(s, d - 1); CM.unmake(s, m, u); }
  return n;
}
const CASES = [
  ["start position", CM.START, [20, 400, 8902, 197281]],
  ["kiwipete", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2039, 97862]],
  ["en passant + pins", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812, 43238]],
  ["promotion + castling", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9467]],
  ["position 5", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486, 62379]],
];
let failed = 0;
for (const [name, fen, want] of CASES) {
  const got = want.map((_, i) => perft(CM.parseFEN(fen), i + 1));
  const ok = got.every((g, i) => g === want[i]);
  if (!ok) failed++;
  console.log((ok ? "PASS " : "FAIL ") + name.padEnd(22) + got.join(", ") + (ok ? "" : "   expected " + want.join(", ")));
}
const status = (fen) => CM.status(CM.parseFEN(fen));
const expect = (label, got, reason) => {
  const ok = !!got && got.reason === reason; if (!ok) failed++;
  console.log((ok ? "PASS " : "FAIL ") + label.padEnd(22) + JSON.stringify(got));
};
expect("stalemate", status("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), "stalemate");
expect("checkmate", status("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1"), "checkmate");
expect("insufficient material", status("8/8/8/4k3/8/8/2B5/4K3 w - - 0 1"), "insufficient material");
expect("fifty-move rule", status("8/8/8/4k3/8/8/2R5/4K3 w - - 100 80"), "fifty-move rule");
const knights = [[62, 45], [6, 21], [45, 62], [21, 6], [62, 45], [6, 21], [45, 62], [21, 6]].map(([from, to]) => ({ from, to }));
expect("threefold repetition", CM.replay(knights).status, "threefold repetition");
const nonPromo = CM.legal(CM.parseFEN(CM.START))[0];
if (nonPromo.promo !== "") { failed++; console.log('FAIL non-promotion moves must have promo "" (the online referee relies on it)'); }
console.log(failed ? `\n${failed} check(s) failed` : "\nAll rules checks passed");
process.exit(failed ? 1 : 0);
