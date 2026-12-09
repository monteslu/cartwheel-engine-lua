// Pirates' pieces timed in a cart, in C and in Lua: sends `pirates_bench <piece> <n>` (examples/pirates/bench.lua,
// examples/pirates-c/timed/bench.c) for every piece to each cart on romdev, each piece three times (the best is
// read: the first run of a piece also warms the caches and, in Lua, lets the JIT compile it), and prints what each
// costs an object in each cart, and Lua over C when there are two. --jit off sends `lua_jit off` first to the Lua
// carts (the interpreter's cost).
//
//   node tools/pirates-bench.mjs <c timed cart> <lua cart> [--gpu gl|webgpu] [--jit off] [--json out.json]
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { Romdev } from './lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const carts = argv.filter((a, i) => !a.startsWith('--') && !['gpu', 'jit', 'json'].includes((argv[i - 1] || '').slice(2)));
const PIECES = [['tick', 3600], ['ai', 600], ['nav', 200], ['ships', 2000], ['shots', 500], ['goods', 2000], ['coast', 100], ['hash', 3000], ['sync', 2000]];
const rows = [];
for (const c of carts) {
  const r = await Romdev.load({ cart: resolve(c), gpu: opt('gpu', 'webgpu'), label: 'pirates-bench' });
  const row = { cart: c, pieces: {} };
  try {
    await r.step(30);
    const f = await r.fields();
    row.lua = 'lua.frames' in f;
    if (row.lua && opt('jit') === 'off') await r.command('lua_jit off');
    for (const [p, n] of PIECES) {
      let best = null;
      for (let k = 0; k < 3; k++) {
        let j = await r.command(`pirates_bench ${p} ${n}`);
        if (typeof j === 'string') j = JSON.parse(j);
        if (!best || j.us < best.us) best = j;
      }
      row.pieces[p] = best;
    }
    if (row.lua) { const g = await r.fields(); row.jit = { on: g['lua.jit_on'], compiled: g['lua.jit_compiled'], failed: g['lua.jit_failed'], rejected: g['lua.jit_rejected'], errors: g['lua.errors'] }; }
  } finally { await r.close(); }
  rows.push(row);
}
console.log('piece      objects ' + rows.map((r) => (r.lua ? 'Lua' : 'C').padStart(4) + ' ns/object  us/call').join('   ') + (rows.length === 2 ? '   second/first' : ''));
for (const [p] of PIECES) {
  const cells = rows.map((r) => `${r.pieces[p].ns_per_object.toFixed(1).padStart(14)} ${(r.pieces[p].us / r.pieces[p].n).toFixed(2).padStart(8)}`);
  console.log(`${p.padEnd(10)} ${String(rows[0].pieces[p].objects).padStart(7)} ${cells.join('   ')}${rows.length === 2 ? '   ' + (rows[1].pieces[p].us / rows[0].pieces[p].us).toFixed(2).padStart(8) : ''}`);
}
for (const r of rows) console.log(`${r.cart}: tick hash ${r.pieces.tick.hash}${r.jit ? `, JIT ${JSON.stringify(r.jit)}` : ''}`);
if (rows.length === 2 && rows[0].pieces.tick.hash !== rows[1].pieces.tick.hash) { console.log('FAIL the two carts reach different states after the same ticks'); process.exitCode = 1; }
if (opt('json')) writeFileSync(resolve(opt('json')), JSON.stringify(rows, null, 2) + '\n');
