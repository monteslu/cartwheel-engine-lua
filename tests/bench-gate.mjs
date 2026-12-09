// The boundary-cost gate: what one call from Lua into the engine costs must stay where phase 1
// measured it (tests/bench-thresholds.json: the baselines and the margin). Runs examples/bench's
// luabench (JIT on) and cbench through romdev, release carts.
//
//   node tests/bench-gate.mjs [--tree build-rel] [--c-tree build-rel] [--gpu gl] [--iters 200000] [--rounds 3]
//
// Each cost is the best of --rounds requests (each the best of 5 loops), in units of the C cart's
// numeric loop from the same run, so a slower machine does not fail the gate and a slower binding does.
// Control: a player built with -DCWL_SLOW_KEYS=ON (struct fields read with lua_getfield instead of
// interned keys; BUILD=build-slow) must fail it: node tests/bench-gate.mjs --tree build-slow exits 1.
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const tree = opt('tree', 'build-rel'), gpu = opt('gpu', 'gl'), iters = +opt('iters', 200000), rounds = +opt('rounds', 3);
const T = JSON.parse(readFileSync(join(ROOT, 'tests/bench-thresholds.json'), 'utf8'));
// the C cart is the release tree's whatever the Lua player's tree is (a control tree builds the Lua player only)
const cart = (n) => (n === 'luabench' && opt('lua-cart', null) ? resolve(opt('lua-cart', null)) : join(ROOT, `examples/bench/${n === 'cbench' ? opt('c-tree', 'build-rel') : tree}/cart-wgpu/carts/${n}.wasc`));
const names = Object.keys(T.calls);

async function measure(name, benches) {
  const r = await Romdev.load({ cart: cart(name), gpu, label: 'benchgate', seed: null });
  const best = {};
  try {
    await r.step(120);
    for (let k = 0; k < rounds; k++) for (const b of benches) {
      const reply = await r.command(`bench ${b} ${b === 'math' ? iters * 10 : iters}`);
      best[b] = Math.min(best[b] ?? Infinity, reply.ns);
    }
    await r.command('mode callbacks 1000');
    await r.step(60); // warm: the JIT compiles what is hot
    const a = await r.fields();
    await r.step(300);
    const b = await r.fields();
    best.callbacks = (b['bench.us_total'] - a['bench.us_total']) / (b['bench.ticks'] - a['bench.ticks']);
    if (name === 'luabench') { best.errors = b['lua.errors'] || 0; best.jit = b['lua.jit_compiled'] || 0; }
  } finally { await r.close(); }
  return best;
}
const lua = await measure('luabench', names);
const c = await measure('cbench', names);
const unit = c.math;
let failed = 0;
console.log(`bench gate (${tree}, ${gpu}): the unit is the C numeric loop, ${unit.toFixed(2)} ns here (${T.unit_baseline_ns} ns where the baselines were measured); margin ${T.margin}`);
if (lua.errors) { failed++; console.log(`FAIL bench gate: the Lua cart reports ${lua.errors} error(s)`); }
if (!lua.jit) { failed++; console.log('FAIL bench gate: the JIT compiled nothing (the gate times the JIT build)'); }
for (const n of names) {
  const base = T.calls[n];
  const got = lua[n] / unit;
  if (base === null) { console.log(`     ${n}: ${lua[n].toFixed(1)} ns = ${got.toFixed(2)} units (C ${c[n].toFixed(1)} ns): no baseline yet`); continue; }
  const limit = (base / T.unit_baseline_ns) * T.margin;
  const ok = got <= limit;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} bench ${n}: ${lua[n].toFixed(1)} ns a call = ${got.toFixed(2)} units, limit ${limit.toFixed(2)} (baseline ${base} ns = ${(base / T.unit_baseline_ns).toFixed(2)} units; C ${c[n].toFixed(1)} ns)`);
}
{
  const ratio = lua.callbacks / c.callbacks, limit = T.callbacks_1000.baseline_ratio * T.margin;
  const ok = ratio <= limit;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} bench callbacks: 1000 per-node Lua functions ${lua.callbacks.toFixed(1)} us a tick, C ${c.callbacks.toFixed(1)} us: ${ratio.toFixed(2)}x, limit ${limit.toFixed(2)}x`);
}
console.log(JSON.stringify({ tree, gpu, unit_ns: unit, lua, c }));
process.exit(failed ? 1 : 0);
