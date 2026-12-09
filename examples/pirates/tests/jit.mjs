// Pirates in Lua, the runtime JIT on against off: the same state and the same picture. The auto race runs twice on
// each backend, once as it ships (hot functions compiled to wasm and linked by the host) and once with `lua_jit off`
// sent before the first tick: pirates.hash, pirates.ripples and pirates.tick must be equal at every frame looked at,
// and the pictures at the last one the same bytes. The run with the JIT must have compiled functions (lua.jit_compiled
// above 0, none failed), and the run without must compile nothing after the switch (what loading compiled before it
// is no longer entered), or the comparison says nothing.
// Control, which must fail: the same race one frame further on is not the same state or picture.
//   node tests/jit.mjs [--gl] [--webgpu] [--cart <pirates_auto.wasc>] [--at 300,900,1500]
import { romdev } from './lib/romdev.mjs';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), OUT = join(ROOT, 'out/jit');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const CART = resolve(arg('--cart', join(ROOT, 'build/cart-wgpu/carts/pirates_auto.wasc')));
const AT = arg('--at', '300,900,1500').split(',').map(Number);
const BACKENDS = process.argv.includes('--gl') ? ['gl'] : process.argv.includes('--webgpu') ? ['webgpu'] : ['gl', 'webgpu'];
const rd = romdev({ session: `pirates-jit-${process.pid}`, agent: process.env.ROMDEV_AGENT || 'pirates-jit' });
mkdirSync(OUT, { recursive: true });
let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); if (!ok) fail++; };
const md5 = (f) => createHash('md5').update(readFileSync(f)).digest('hex');

async function run(gpu, tag, jit, extra = 0) {
  await rd.load(CART, gpu, { deterministicSeed: 1, deterministicStepMs: 1000 / 60 });
  await rd.cmd(jit ? 'lua_jit on' : 'lua_jit off'); // a request either way: the two runs stay in step
  const before = +(await rd.read('lua.jit_compiled')); // what loading compiled, before the switch
  const states = [];
  let frame = 0;
  for (const f of AT) {
    const to = f + (f === AT[AT.length - 1] ? extra : 0) - (f === AT[AT.length - 1] ? 1 : 0);
    while (frame < to) { const n = Math.min(600, to - frame); await rd.step(n); frame += n; }
    if (f !== AT[AT.length - 1]) states.push(`${await rd.read('pirates.hash')}/${await rd.read('pirates.ripples')}@${await rd.read('pirates.tick')}`);
  }
  const png = join(OUT, `${gpu}-${tag}.png`);
  await rd.shot(png); // the last frame is stepped with its picture
  states.push(`${await rd.read('pirates.hash')}/${await rd.read('pirates.ripples')}@${await rd.read('pirates.tick')}`);
  return { states: states.join(' '), picture: md5(png), before, compiled: +(await rd.read('lua.jit_compiled')), failed: +(await rd.read('lua.jit_failed')),
    on: +(await rd.read('lua.jit_on')), errors: +(await rd.read('lua.errors')) };
}

for (const gpu of BACKENDS) {
  console.log(`--- ${gpu}`);
  const on = await run(gpu, 'jit-on', true), off = await run(gpu, 'jit-off', false);
  check(`${gpu} the JIT compiled and linked functions, none failed`, on.on === 1 && on.compiled > 0 && on.failed === 0 && on.errors === 0, `${on.compiled} compiled, ${on.failed} failed, lua.errors ${on.errors}`);
  check(`${gpu} with lua_jit off nothing more is compiled, and the run with it compiles more`, off.on === 0 && off.compiled === off.before && on.compiled > on.before && off.errors === 0, `off: jit_on ${off.on}, ${off.compiled} compiled (${off.before} while loading); on: ${on.compiled} (${on.before} while loading)`);
  check(`${gpu} JIT on and off: the same state at frames ${AT.join(', ')}`, on.states === off.states, `${on.states}${on.states === off.states ? '' : ' against ' + off.states}`);
  check(`${gpu} JIT on and off: the same picture at frame ${AT[AT.length - 1]}`, on.picture === off.picture, `md5 ${on.picture}${on.picture === off.picture ? '' : ' against ' + off.picture}`);
  const later = await run(gpu, 'control', true, 1);
  check(`${gpu} control: one frame further on is another state and another picture`, later.states !== on.states && later.picture !== on.picture, `${later.states.split(' ').pop()}, md5 ${later.picture}`);
}
console.log(fail ? `${fail} FAILED` : 'all ok');
await rd.bye(fail ? 1 : 0);
