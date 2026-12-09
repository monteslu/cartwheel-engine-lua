// The game's state at given frames of a deterministic run, for comparing builds: one JSON line per cart with the
// debug fields matching --fields (default: game.hash, game.ticks and the JIT's counters) at each frame of --at.
// With --same the carts must agree on game.hash and game.ticks at every frame (exit 1 when they do not); with
// --differ the LAST cart must disagree with the first somewhere (a control that must fail: exit 1 when it agrees).
//
//   node tools/hashes.mjs <cart.wasc>... [--gpu gl|webgpu] [--at 300,600,700,900] [--fields <regex>] [--same] [--differ]
import { resolve } from 'node:path';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const VALUED = ['gpu', 'at', 'fields'];
const carts = argv.filter((a, i) => !a.startsWith('--') && !VALUED.includes((argv[i - 1] || '').slice(2)));
const at = opt('at', '300,600,700,900').split(',').map(Number), re = new RegExp(opt('fields', '^(game\\.(hash|ticks)|lua\\.(jit_compiled|jit_specialized|jit_failed|jit_bails|errors))$'));
const gpu = opt('gpu', 'gl');
const rows = [];
for (const c of carts) {
  const r = await Romdev.load({ cart: resolve(c), gpu, label: 'hashes' });
  const row = { cart: c, gpu, frames: {} };
  try {
    for (const f of at) {
      await r.stepTo(f);
      row.frames[f] = Object.fromEntries(Object.entries(await r.fields()).filter(([k]) => re.test(k)));
    }
  } finally { await r.close(); }
  rows.push(row);
  console.log(JSON.stringify(row));
}
const key = (row) => at.map((f) => `${row.frames[f]['game.hash']}@${row.frames[f]['game.ticks']}`).join(' ');
let bad = 0;
if (argv.includes('--same')) {
  for (const row of rows.slice(1, argv.includes("--differ") ? -1 : undefined)) if (key(row) !== key(rows[0])) { bad++; console.log(`FAIL ${row.cart}: ${key(row)} is not ${rows[0].cart}'s ${key(rows[0])}`); }
  if (!bad) console.log(`ok   ${rows.length - (argv.includes("--differ") ? 1 : 0)} carts, the same game.hash and tick at frames ${at.join(', ')} on ${gpu}: ${key(rows[0])}`);
}
if (argv.includes('--differ')) {
  const last = rows[rows.length - 1];
  if (key(last) === key(rows[0])) { bad++; console.log(`FAIL control: ${last.cart} has the same game.hash as ${rows[0].cart}`); }
  else console.log(`ok   control: ${last.cart} differs from ${rows[0].cart}, as it must (${key(last)})`);
}
process.exit(bad ? 1 : 0);
