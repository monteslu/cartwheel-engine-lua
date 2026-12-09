// What one math.fround costs in a running cart: a loop of x = fround(x * a + b) timed inside the game (lua_eval),
// best of 5 runs of 2,000,000 rounds, against the same loop without the rounding; with the JIT, then with it off.
// Prints one JSON line per cart: nanoseconds per iteration.
//
//   node tools/fround-bench.mjs <cart.wasc>... [--gpu gl|webgpu]
import { resolve } from 'node:path';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const gpu = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl';
const carts = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--gpu');
const chunk = (round) => `
local f, t = math.fround, cw.clock
local function run(n) local x = 0.5 for i = 1, n do x = ${round ? 'f(x * 0.999 + 0.25)' : 'x * 0.999 + 0.25'} end return x end
run(200000) run(200000) run(200000)
local best, x = 1e9, 0
for r = 1, 5 do local t0 = t() x = run(2000000) local dt = t() - t0 if dt < best then best = dt end end
return string.format("%.2f %.17g", best / 2000000 * 1e9, x)`;
const hex = (s) => Buffer.from(s).toString('hex');
for (const c of carts) {
  const r = await Romdev.load({ cart: resolve(c), gpu, label: 'fround' });
  try {
    await r.step(120);
    const one = async () => { const [a, xa] = String(await r.command(`lua_eval ${hex(chunk(true))}`)).split(' '); const [b] = String(await r.command(`lua_eval ${hex(chunk(false))}`)).split(' '); return { fround_ns: +a, plain_ns: +b, added_ns: +(a - b).toFixed(2), x: xa }; };
    const jit = await one();
    await r.command('lua_jit off');
    const interp = await one();
    console.log(JSON.stringify({ cart: c, jit, interpreter: interp, same_result: jit.x === interp.x }));
  } finally { await r.close(); }
}
