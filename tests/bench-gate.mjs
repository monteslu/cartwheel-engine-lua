// The boundary-cost gate: what a call from Lua into the engine costs must stay where it was measured
// (tests/bench-thresholds.json: the baselines and the margin). Runs examples/bench's luabench (JIT on)
// and cbench through romdev, release carts.
//
//   node tests/bench-gate.mjs [--tree build-rel] [--c-tree build-rel] [--lua-cart <.wasc>] [--gpu gl]
//                             [--iters 100000] [--rounds 4]
//
// Every loop is timed inside the cart (bench_all: the best of 5 x 2 timings a request, the best of
// --rounds requests here). A cost is gated in units of the same cart's bare crossing (cw.nop(): into C
// and back) from the same run, so a slower or busier machine does not fail the gate and a slower binding
// does; the crossing itself is gated against the C cart's cw_node_get in the same run.
// Control: a player built with -DCWL_SLOW_KEYS=ON (struct fields read with lua_getfield instead of
// interned keys; BUILD=build-slow) must fail it: node tests/bench-gate.mjs --tree build-slow exits 1.
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const tree = opt('tree', 'build-rel'), gpu = opt('gpu', 'gl'), iters = +opt('iters', 100000), rounds = +opt('rounds', 4);
const T = JSON.parse(readFileSync(join(ROOT, 'tests/bench-thresholds.json'), 'utf8'));
// the C cart is the release tree's whatever the Lua player's tree is (a control tree builds the Lua player only)
const cart = (n) => (n === 'luabench' && opt('lua-cart', null) ? resolve(opt('lua-cart', null)) : join(ROOT, `examples/bench/${n === 'cbench' ? opt('c-tree', 'build-rel') : tree}/cart-wgpu/carts/${n}.wasc`));

const sessions = {};
for (const name of ['luabench', 'cbench']) { sessions[name] = await Romdev.load({ cart: cart(name), gpu, label: 'benchgate', seed: null }); await sessions[name].step(120); }
const best = { luabench: {}, cbench: {} };
try {
  // the two carts turn about, so a busy stretch of the machine falls on both
  for (let k = 0; k < rounds; k++) for (const name of ['luabench', 'cbench']) {
    const reply = await sessions[name].command(`bench_all ${iters} 2`);
    for (const [b, ns] of Object.entries(reply)) best[name][b] = Math.min(best[name][b] ?? Infinity, ns);
    await sessions[name].step(10);
  }
  for (const name of ['luabench', 'cbench']) {
    const r = sessions[name];
    await r.command('mode callbacks 1000');
    await r.step(60); // warm: the JIT compiles what is hot
    let cb = Infinity;
    for (let k = 0; k < 3; k++) {
      const a = await r.fields();
      await r.step(120);
      const b = await r.fields();
      cb = Math.min(cb, (b['bench.us_total'] - a['bench.us_total']) / (b['bench.ticks'] - a['bench.ticks']));
      if (name === 'luabench') { best[name].errors = b['lua.errors'] || 0; best[name].jit = b['lua.jit_compiled'] || 0; }
    }
    best[name].callbacks = cb;
  }
} finally { for (const r of Object.values(sessions)) await r.close(); }
const lua = best.luabench, c = best.cbench;
let failed = 0;
const line = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
console.log(`bench gate (${opt('lua-cart', tree)}, ${gpu}): the unit is this cart's bare crossing, cw.nop(): ${lua.nop.toFixed(1)} ns here; margin ${T.margin}`);
if (lua.errors) line(false, `bench gate: the Lua cart reports ${lua.errors} error(s)`);
if (!lua.jit) line(false, 'bench gate: the JIT compiled nothing (the gate times the JIT build)');
{
  const got = lua.nop / c.node_get, limit = T.crossing.baseline * T.margin;
  line(got <= limit, `bench crossing: cw.nop() ${lua.nop.toFixed(1)} ns = ${got.toFixed(2)} of C's cw_node_get (${c.node_get.toFixed(1)} ns), limit ${limit.toFixed(2)} (baseline ${T.crossing.baseline})`);
}
for (const [n, base] of Object.entries(T.calls)) {
  const got = lua[n] / lua.nop, limit = base * T.margin;
  line(got <= limit, `bench ${n}: ${lua[n].toFixed(1)} ns a call = ${got.toFixed(2)} crossings, limit ${limit.toFixed(2)} (baseline ${base}; the call in C ${c[n].toFixed(1)} ns)`);
}
{
  const ratio = lua.callbacks / c.callbacks, limit = T.callbacks_1000.baseline_ratio * T.margin;
  line(ratio <= limit, `bench callbacks: 1000 per-node Lua functions ${lua.callbacks.toFixed(1)} us a tick, C ${c.callbacks.toFixed(1)} us: ${ratio.toFixed(2)}x, limit ${limit.toFixed(2)}x`);
}
console.log(JSON.stringify({ tree: opt('lua-cart', tree), gpu, lua, c }));
process.exit(failed ? 1 : 0);
