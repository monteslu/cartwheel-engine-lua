// The binding benchmarks through romdev: examples/bench's luabench (JIT on, then off) and cbench.
// Prints one JSON line per measurement and a table at the end.
//
//   node tools/bench.mjs [--tree build-rel] [--gpu gl] [--iters 200000] [--frames 300]
import { resolve } from 'node:path';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const tree = opt('tree', 'build-rel'), gpu = opt('gpu', 'gl'), iters = +opt('iters', 200000), frames = +opt('frames', 300);
const cart = (n) => resolve(`examples/bench/${tree}/cart-wgpu/carts/${n}.wasc`);
const BENCHES = ['empty', 'nop', 'pos_get', 'pos_set', 'prop_get', 'prop_set', 'sugar_get', 'sugar_set', 'node_get', 'struct', 'struct_out', 'math'];
const MODES = [['idle', 0], ['callbacks', 1], ['callbacks', 100], ['callbacks', 1000], ['alloc', 100], ['alloc', 4000]];
const rows = {};
const put = (config, key, v) => { (rows[key] ||= {})[config] = v; console.log(JSON.stringify({ config, key, ...v })); };

async function run(config, name, pre = []) {
  const r = await Romdev.load({ cart: cart(name), gpu, label: 'bench', seed: null });
  try {
    await r.step(120);
    for (const c of pre) await r.command(c);
    for (const b of BENCHES) {
      const reply = await r.command(`bench ${b} ${b === 'math' || b === 'empty' ? iters * 10 : iters}`);
      put(config, `call ${b}`, { ns: reply.ns });
    }
    for (const [mode, n] of MODES) {
      if (name === 'cbench' && mode === 'alloc') continue;
      await r.command(`mode ${mode} ${n}`);
      await r.step(60); // warm: the JIT compiles what is hot
      if (name === 'luabench') await r.command('lua_gc reset');
      const a = await r.fields();
      await r.step(frames);
      const b = await r.fields();
      const ticks = b['bench.ticks'] - a['bench.ticks'];
      const v = { us_tick: (b['bench.us_total'] - a['bench.us_total']) / ticks };
      if (name === 'luabench') Object.assign(v, {
        gc_us_max: b['host.lua.gc_us_max'], gc_us_tick: (b['host.lua.gc_us_total'] - a['host.lua.gc_us_total']) / ticks,
        alloc_frames: b['lua.alloc_frames'] - a['lua.alloc_frames'], heap_kb: b['lua.heap_kb'],
        jit_compiled: b['lua.jit_compiled'], jit_specialized: b['lua.jit_specialized'], errors: b['lua.errors'] });
      put(config, `tick ${mode} ${n}`, v);
    }
  } finally { await r.close(); }
}
await run('lua-jit', 'luabench');
await run('lua-nojit', 'luabench', ['lua_jit off']);
await run('c', 'cbench');
console.log('\nkey | lua-jit | lua-nojit | c');
for (const [k, v] of Object.entries(rows)) {
  const f = (x) => (x ? (x.ns !== undefined ? x.ns.toFixed(1) + ' ns' : x.us_tick.toFixed(2) + ' us' + (x.gc_us_max !== undefined ? ` (gc max ${x.gc_us_max.toFixed(0)} us)` : '')) : '-');
  console.log(`${k} | ${f(v['lua-jit'])} | ${f(v['lua-nojit'])} | ${f(v.c)}`);
}
