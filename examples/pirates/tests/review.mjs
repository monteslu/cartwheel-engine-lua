// Pirates through romdev, GL and WebGPU: what stands on the islands is supported, nothing floats, no hull overlaps
// the shore, on both maps and every graphics preset; captains left idle at their harbors keep their hulls; the hull,
// escape and route scenarios pass. The C game's review script (more-cartwheel-examples tests/pirates-review.mjs),
// on the server the run is given (ROMDEV_URL) instead of one of its own.
// Controls, which must fail: a prop raised 20 m is reported unsupported (pirates_placement 1), and so is a rock
// whose lowest corner is buried while an edge stands clear (pirates_placement 2).
//   node tests/review.mjs [--gl] [--webgpu] [--cart <path>] [--lua]   (--lua: the cart is the Lua build; its lua.errors must be 0)
import { romdev } from './lib/romdev.mjs';
import { mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : resolve(HERE, '..'), OUT = join(ROOT, 'out/review');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const CART = resolve(arg('--cart', join(ROOT, 'build/cart-wgpu/carts/pirates.wasc')));
const LUA = process.argv.includes('--lua');
const BACKENDS = process.argv.includes('--gl') ? ['gl'] : process.argv.includes('--webgpu') ? ['webgpu'] : ['gl', 'webgpu'];
const rd = romdev({ session: `pirates-review-${process.pid}`, agent: process.env.ROMDEV_AGENT || 'pirates-review' });
mkdirSync(OUT, { recursive: true });
let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); if (!ok) fail++; };
const J = (v) => JSON.stringify(v);

const REVIEWS = [
  { map: 0, expectPlacement: { unsupported: 0, floating: 0, overlaps: 0, props: 85, buried_rocks: 0 } },
  { map: 1, expectPlacement: { unsupported: 0, floating: 0, overlaps: 0, props: 115, buried_rocks: 0 } },
];
const PRESETS = ['verylow', 'low', 'medium', 'high', 'ultra'], IDLE_FRAMES = 1560;

for (const gpu of BACKENDS) {
  console.log(`--- ${gpu}`);
  await rd.load(CART, gpu, { deterministicSeed: 1, deterministicStepMs: 1000 / 60 });
  await rd.step(30);
  // four controllers join from the title, each with its own Start
  await rd.seq([[{}, 1, { start: true }, { start: true }, { start: true }], [{}, 1, {}, {}, {}], [{ start: true }, 1, {}, {}, {}], [{}, 2, {}, {}, {}]]);
  check(`${gpu} four controllers join and sail`, (await rd.read('pirates.humans')) === 4 && (await rd.read('pirates.state')) === 1, `humans ${await rd.read('pirates.humans')}, state ${await rd.read('pirates.state')}`);
  for (const review of REVIEWS) {
    const map = review.map, tag = `${gpu} map ${map}`;
    await rd.cmd('pirates_map ' + map); await rd.cmd('pirates_match 1 4'); await rd.step(8);
    const placement = await rd.cmd('pirates_placement');
    const control = await rd.cmd('pirates_placement 1');
    check(`${tag} control: a prop raised 20 m is reported`, control.unsupported > 0 && control.max_ground_gap > 0.1, J(control));
    check(`${tag} the control put its prop back`, (await rd.cmd('pirates_placement')).unsupported === 0, 'unsupported 0 again');
    const rock = await rd.cmd('pirates_placement 2');
    check(`${tag} control: a rock with a buried corner and a raised edge is reported`, rock.unsupported === 1 && rock.max_ground_gap > 0.01 && rock.control_bbox_gap < 0, J(rock));
    check(`${tag} the rock control put its rock back`, (await rd.cmd('pirates_placement')).unsupported === 0, 'unsupported 0 again');
    const want = review.expectPlacement;
    check(`${tag} grounding: every prop supported, no cargo floating, no hull in the shore`,
      placement.props > 50 && placement.cargo > 0 && placement.ships === 6 && Object.entries(want).every(([k, v]) => placement[k] === v), J(placement));
    for (const q of PRESETS) {
      await rd.cmd('quality ' + q); await rd.step(16);
      const errors = await rd.read('cw.gpu.errors'), skipped = await rd.read('render.skipped');
      let detail = `gpu errors ${errors}, frames skipped ${skipped}`, ok = errors === 0 && skipped === 0;
      if (q === 'verylow') { // the scenery at a coarser level of detail: what stands on it must still be supported
        const p = await rd.cmd('pirates_placement');
        ok = ok && p.unsupported === 0 && p.floating === 0; detail += `, unsupported ${p.unsupported}, floating ${p.floating}`;
      }
      await rd.shot(join(OUT, `${gpu}-map${map}-${q}.png`));
      check(`${tag} preset ${q}`, ok, detail);
    }
    // idle captains may learn the controls at their home anchorage without the patrol camping there
    await rd.cmd('quality high'); await rd.step(IDLE_FRAMES);
    const hp = await rd.read('pirates.hp');
    check(`${tag} four idle captains keep their hulls for ${IDLE_FRAMES} frames`, J(hp) === J([100, 100, 100, 100]), J(hp));
    check(`${tag} no hull overlaps the shore afterwards`, (await rd.cmd('pirates_placement')).overlaps === 0, 'overlaps 0');
  }
  const hull = await rd.cmd('pirates_test_hull');
  check(`${gpu} hulls: spawns clear, no penetration, every case blocked and reversed clear`, hull.spawns_clear === 1 && hull.no_penetration === 1 && hull.blocked === hull.cases && hull.reversed_clear === hull.cases, J(hull));
  for (const text of ['pirates_test_escape', 'pirates_test_route']) {
    const r = await rd.cmd(text);
    check(`${gpu} ${text}`, r.banked === 3, J(r));
  }
  if (LUA) { const e = await rd.read('lua.errors'); check(`${gpu} no Lua errors`, e === 0, `lua.errors ${e}`); }
}
console.log(fail ? `${fail} FAILED` : 'all ok');
await rd.bye(fail ? 1 : 0);
