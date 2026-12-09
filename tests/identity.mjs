// Lantern Trail in Lua plays the same game as the C starter, tick for tick: the debug field game.hash
// (positions and progress folded every tick) is the same number in both carts at every frame compared,
// on GL and on WebGPU. The bindings are generated; this is what says they still mean what C means.
//
//   node tests/identity.mjs [--gpu gl|webgpu|both] [--tree build|build-rel]
//
// The C cart is the pinned starter's own build (./build.sh, ONLY=c for it alone). Control: the Lua cart
// ten frames further on must NOT match (the hash moves with the game, so equal numbers mean equal play).
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const tree = opt('tree', 'build'), gpuArg = opt('gpu', 'both');
const FRAMES = [300, 600, 700, 900];
const FIELDS = ['game.hash', 'game.ticks', 'game.lanterns', 'game.done', 'game.respawns'];
const carts = {
  lua: join(ROOT, `examples/lanterntrail/${tree}/cart-wgpu/carts/lanterntrail_auto.wasc`),
  c: join(ROOT, `deps/cartwheel-starter/${tree}/cart-wgpu/carts/lanterntrail_auto.wasc`),
};
async function trace(cart, gpu, frames) {
  const r = await Romdev.load({ cart, gpu, label: 'identity' });
  const out = [];
  try {
    for (const f of frames) {
      await r.stepTo(f);
      const v = await r.fields();
      out.push(Object.fromEntries(FIELDS.map((k) => [k, v[k]])));
      out.allocFrames = v['lua.alloc_frames'];
      if (v['lua.errors']) throw new Error(`the Lua cart reports ${v['lua.errors']} error(s) by frame ${f}: ${JSON.stringify(await r.command('lua_errors').catch((e) => e.message))}`);
    }
  } finally { await r.close(); }
  return out;
}
let failed = 0;
for (const gpu of gpuArg === 'both' ? ['gl', 'webgpu'] : [gpuArg]) {
  const [lua, c, moved] = await Promise.all([trace(carts.lua, gpu, FRAMES), trace(carts.c, gpu, FRAMES), trace(carts.lua, gpu, [FRAMES[0] + 10])]);
  FRAMES.forEach((f, i) => {
    const same = FIELDS.every((k) => lua[i][k] === c[i][k]) && lua[i]['game.hash'] !== undefined;
    if (!same) failed++;
    console.log(`${same ? 'ok  ' : 'FAIL'} identity ${gpu} frame ${f}: Lua ${JSON.stringify(lua[i])}${same ? ' = C' : ` != C ${JSON.stringify(c[i])}`}`);
  });
  // garbage: a tick of the game allocates nothing (phase 1: 11 or 12 allocating frames in 900: init, the starts, a lantern found)
  const quiet = lua.allocFrames !== undefined && lua.allocFrames <= 30;
  if (!quiet) failed++;
  console.log(`${quiet ? 'ok  ' : 'FAIL'} identity ${gpu}: ${lua.allocFrames} of ${FRAMES[FRAMES.length - 1]} frames allocated in Lua (at most 30: a normal tick makes no garbage)`);
  const control = moved[0]['game.hash'] !== c[0]['game.hash'];
  if (!control) failed++;
  console.log(`${control ? 'ok  ' : 'FAIL'} identity ${gpu} control: ten frames on the hash is ${moved[0]['game.hash']}, ${control ? 'not' : 'still'} the C cart's ${c[0]['game.hash']} at frame ${FRAMES[0]}`);
}
process.exit(failed ? 1 : 0);
