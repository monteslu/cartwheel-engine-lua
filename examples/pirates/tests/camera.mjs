// Pirates never shakes the screen: the camera is one fixed view of the whole map. Through an auto race with cannon
// fire, hits, sinkings and the volcano's first rockfall, the camera's place, turn and field of view are read every
// 123 frames and must never change; and the game's source must set the camera in one place only, when the world is
// made (a shake between two looks would need a second place that moves it).
// Controls, which must fail: a camera nudged by a debug request is seen as moved; a source that moves the camera in
// a second place is counted.
//   node tests/camera.mjs [--gl] [--webgpu] [--cart <pirates_auto.wasc>]
import { romdev } from './lib/romdev.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const CART = resolve(arg('--cart', join(ROOT, 'build/cart-wgpu/carts/pirates_auto.wasc')));
const BACKENDS = process.argv.includes('--gl') ? ['gl'] : process.argv.includes('--webgpu') ? ['webgpu'] : ['gl', 'webgpu'];
const rd = romdev({ session: `pirates-camera-${process.pid}`, agent: process.env.ROMDEV_AGENT || 'pirates-camera' });
let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); if (!ok) fail++; };
const view = async () => JSON.stringify([await rd.cmd('get Root/Camera position'), await rd.cmd('get Root/Camera rotation'), await rd.cmd('get Root/Camera fov')]);

for (const gpu of BACKENDS) {
  await rd.load(CART, gpu, { deterministicSeed: 1, deterministicStepMs: 1000 / 60 });
  await rd.step(30);
  const first = await view();
  const seen = new Set([first]);
  let looks = 1, hits = 0, shots = 0;
  // through the first rockfall (tick 1290)
  for (let f = 30; f < 1500; f += 123) {
    await rd.step(123);
    seen.add(await view()); looks++;
    hits += (await rd.read('pirates.hit_ticks')).filter((t) => t > 0).length;
  }
  shots = +(await rd.read('pirates.shots'));
  const impacts = +(await rd.read('pirates.rock_impacts'));
  check(`${gpu} the camera never moves`, seen.size === 1 && shots > 30 && hits > 0 && impacts > 0, `${looks} looks, one view ${first}; ${shots} shots, hits showing at ${hits} looks, ${impacts} rocks landed`);
  await rd.cmd('set Root/Camera position vec3(0.3,68,24)'); await rd.step(1);
  const moved = await view();
  check(`${gpu} control: a camera moved 0.3 m is seen`, moved !== first, moved);
}
// the source: every place that turns or moves the camera node (the C game's G.camera, the Lua port's the same)
const SRC = existsSync(join(ROOT, 'src')) ? readdirSync(join(ROOT, 'src')).map((f) => join(ROOT, 'src', f)) : readdirSync(ROOT).filter((f) => f.endsWith('.lua')).map((f) => join(ROOT, f));
const movers = (text) => (text.match(/node3d_(set_[a-z_]+|look_at|translate|rotate[a-z_]*)\s*\(\s*G\.camera\b/g) || []).length;
const places = SRC.reduce((n, f) => n + movers(readFileSync(f, 'utf8')), 0);
check('the source sets the camera once, when the world is made', places === 1, `${places} place(s) in ${SRC.length} files`);
check('control: a second place that moves the camera is counted', movers('cw.node3d_look_at(G.camera, 0, 0, 2, 0, 1, 0)\ncw.node3d_set_position(G.camera, x, y, z)') === 2, 'counted 2');
console.log(fail ? `${fail} FAILED` : 'all ok');
await rd.bye(fail ? 1 : 0);
