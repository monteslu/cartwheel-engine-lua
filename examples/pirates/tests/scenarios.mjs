// Pirates through romdev: the game's scenario requests, each with the C game's own pass rule and its control.
//   wind      points of sail, harbor to harbor, the AI's choice of two crates (more-cartwheel-examples
//             tests/pirates-wind.mjs); controls: sw wind_blind 1 picks the slower crate at least once, sw no_wind 1
//             has no beam reach
//   arcs      cannonballs fly in arcs and land on their rings (pirates-arcs.mjs); control: sw flat_shots 1
//   labels    no annotation over the sea covers another (pirates-labels.mjs); control: sw labels_stack 1
//   voyage, recovery, eruption, salvage   the rule scenarios (pirates_test_*), every flag of each reply set
// Those three checks ran the native game in the examples repository; here they run the cart, on both maps.
//
// With --against <cart> every reply of the deterministic scenarios (wind, voyage, recovery, eruption, salvage, hull,
// escape, route, and a simulated race) must be the same text from both carts: the C game and its Lua port give the
// same answers, number for number. Its control: the same request with other arguments must not be the same text.
//   node tests/scenarios.mjs [--gl] [--webgpu] [--cart <path>] [--against <cart>] [--only wind,arcs,...]
import { romdev } from './lib/romdev.mjs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : resolve(HERE, '..');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const CART = resolve(arg('--cart', join(ROOT, 'build/cart-wgpu/carts/pirates.wasc')));
const AGAINST = arg('--against', null);
const ONLY = (arg('--only', '') || '').split(',').filter(Boolean);
const want = (n) => !ONLY.length || ONLY.includes(n);
const BACKENDS = process.argv.includes('--gl') ? ['gl'] : process.argv.includes('--webgpu') ? ['webgpu'] : ['gl', 'webgpu'];
const rd = romdev({ session: `pirates-scenarios-${process.pid}`, agent: process.env.ROMDEV_AGENT || 'pirates-scenarios' });
let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); if (!ok) fail++; };
const J = (v) => JSON.stringify(v);
const LOAD = { deterministicSeed: 1, deterministicStepMs: 1000 / 60 };
const fresh = async (cart, gpu) => { await rd.load(cart, gpu, LOAD); await rd.step(30); };

async function wind(gpu) {
  for (const map of [0, 1]) {
    await rd.cmd(`pirates_map ${map}`);
    const w = await rd.cmd('pirates_test_wind');
    check(`${gpu} map ${map}: points of sail`, w.beam > w.running && w.running > w.beating && w.beam >= 1.5 * w.beating,
      `beam reach ${w.beam.toFixed(2)} m/s, running ${w.running.toFixed(2)}, beating ${w.beating.toFixed(2)} (by heading ${w.speed_by_heading.map((v) => v.toFixed(2)).join(' ')})`);
    check(`${gpu} map ${map}: harbor to harbor`, w.harbor_legs > 0 && w.stuck === 0, `${w.harbor_legs} legs, ${w.stuck} not arrived in 40 s, ${w.harbor_ticks} ticks in all`);
    let controlWrong = 0;
    for (const nearDown of [0, 1]) {
      const c = nearDown ? await rd.cmd('pirates_test_wind 1') : w;
      const faster = c.upwind_crate_ticks < c.downwind_crate_ticks ? 'upwind' : 'downwind';
      const sailed = [c.upwind_crate_ticks, c.downwind_crate_ticks].every((t) => t > 0 && t < 3600);
      check(`${gpu} map ${map}, the nearer crate ${c.nearer}: the AI sails for the crate that pays first`, sailed && c.picked === faster,
        `picked the ${c.picked} crate; to it and home: upwind ${c.upwind_crate_ticks} ticks, downwind ${c.downwind_crate_ticks}`);
      await rd.cmd('sw wind_blind 1');
      const b = await rd.cmd(`pirates_test_wind ${nearDown}`);
      await rd.cmd('sw wind_blind 0');
      if (b.picked !== faster) controlWrong++;
    }
    check(`${gpu} map ${map} control: sw wind_blind 1 (the nearer crate) picks the slower one at least once`, controlWrong > 0, `${controlWrong} of 2`);
    await rd.cmd('sw no_wind 1');
    const n = await rd.cmd('pirates_test_wind');
    await rd.cmd('sw no_wind 0');
    check(`${gpu} map ${map} control: sw no_wind 1 has no beam reach`, n.beam < 1.5 * n.beating, `beam ${n.beam.toFixed(2)}, beating ${n.beating.toFixed(2)}`);
  }
  await rd.cmd('pirates_map 0');
}

// a four-captain race (three of them bots, all fighting from the first minute) for 2400 frames on each map
async function race(gpu, map, sw) {
  await fresh(CART, gpu);
  await rd.cmd(`pirates_map ${map}`); await rd.cmd('pirates_match 1 1');
  if (sw) await rd.cmd(sw);
  for (let f = 0; f < 2400; f += 600) await rd.step(600);
  return { peak: +(await rd.read('pirates.shot_peak')), err: +(await rd.read('pirates.shot_aim_error')), shots: +(await rd.read('pirates.shots')),
    map: +(await rd.read('pirates.map')), state: +(await rd.read('pirates.state')), max: +(await rd.read('pirates.label_overlaps_max')) };
}
async function arcsAndLabels(gpu) {
  for (const map of [0, 1]) {
    const ok = await race(gpu, map, null);
    if (want('arcs')) check(`${gpu} map ${map}: balls arc and land on their rings`, ok.map === map && ok.shots > 30 && ok.peak >= 3.5 && ok.err > 0 && ok.err <= 0.6,
      `map ${ok.map}, ${ok.shots} shots, highest ball ${ok.peak.toFixed(2)} m, farthest splash from its ring ${ok.err.toFixed(3)} m`);
    if (want('labels')) check(`${gpu} map ${map}: a four-captain race, no annotation covers another`, ok.state === 1 && ok.map === map && ok.shots > 30 && ok.max === 0,
      `state ${ok.state}, map ${ok.map}, ${ok.shots} shots fired, most overlapping pairs in a frame ${ok.max}`);
    if (want('arcs')) {
      const ctl = await race(gpu, map, 'sw flat_shots 1');
      check(`${gpu} map ${map} control: sw flat_shots 1 peaks under 1 m`, ctl.shots > 30 && ctl.peak < 1, `highest ball ${ctl.peak.toFixed(2)} m`);
    }
    if (want('labels')) {
      const ctl = await race(gpu, map, 'sw labels_stack 1');
      check(`${gpu} map ${map} control: sw labels_stack 1 overlaps`, ctl.shots > 30 && ctl.max > 0, `most overlapping pairs in a frame ${ctl.max}`);
    }
  }
}

const allSet = (r, keys) => keys.every((k) => r[k] === 1);
async function rules(gpu) {
  for (const humans of [1, 2, 3, 4]) {
    const v = await rd.cmd(`pirates_test_voyage ${humans}`);
    check(`${gpu} voyage with ${humans}: supply, blockade, victory`, v.players === humans && v.quota === 10 + (humans - 1) * 7 && allSet(v, ['provision', 'blockade', 'victory']), J(v));
  }
  const rec = await rd.cmd('pirates_test_recovery');
  check(`${gpu} recovery: sinking, respawn, protection and its end`, allSet(rec, ['initial_unshielded', 'sunk', 'recovered', 'protected', 'duration', 'expired', 'firing_ends_protection']), J(rec));
  const er = await rd.cmd('pirates_test_eruption');
  check(`${gpu} eruption: warning, damage, one impact, harbors safe, the lagoon quiet, the AI clears the water`,
    allSet(er, ['harbors_safe', 'warning', 'damage_and_escape', 'single_impact', 'reset', 'lagoon_quiet']) && er.ai_escapes === er.ai_scenarios, J(er));
  const sal = await rd.cmd('pirates_test_salvage');
  check(`${gpu} salvage: the manifest drops, upgrades stay, a restart is clean`, allSet(sal, ['manifest', 'retained', 'reset']) && J(sal.salvage) === J([1, 2, 3]), J(sal));
}

// the deterministic requests whose replies two builds must give alike, in this order from a fresh load
const SAME = ['pirates_test_wind', 'pirates_test_wind 1', 'pirates_map 1', 'pirates_test_wind', 'pirates_map 0', 'pirates_test_voyage 2', 'pirates_test_recovery',
  'pirates_test_eruption', 'pirates_test_salvage', 'pirates_test_hull', 'pirates_test_escape', 'pirates_test_route', 'pirates_simulate 5400', 'pirates_ai 0', 'pirates_ai 5'];
async function replies(cart, gpu, list) {
  await fresh(cart, gpu);
  const out = [];
  for (const c of list) out.push(J(await rd.cmd(c)));
  return out;
}

for (const gpu of BACKENDS) {
  console.log(`--- ${gpu}`);
  if (want('wind') || want('rules')) await fresh(CART, gpu);
  if (want('wind')) await wind(gpu);
  if (want('rules')) await rules(gpu);
  if (want('arcs') || want('labels')) await arcsAndLabels(gpu);
  if (AGAINST && want('same')) {
    const a = await replies(CART, gpu, SAME), b = await replies(resolve(AGAINST), gpu, SAME);
    let same = 0;
    for (let i = 0; i < SAME.length; i++) {
      if (a[i] === b[i]) same++;
      else console.log(`FAIL ${gpu} ${SAME[i]}: the two carts differ\n    ${a[i].slice(0, 700)}\n    ${b[i].slice(0, 700)}`), fail++;
    }
    check(`${gpu} the same replies from both carts`, same === SAME.length, `${same} of ${SAME.length} requests, ${a.join('').length} characters of replies`);
    // control: the comparison can tell replies apart (a shorter simulated race is another reply)
    const c = await replies(resolve(AGAINST), gpu, ['pirates_simulate 5399']);
    check(`${gpu} control: a race one tick shorter is not the same reply`, c[0] !== a[SAME.indexOf('pirates_simulate 5400')], 'differs, as it must');
  }
}
console.log(fail ? `${fail} FAILED` : 'all ok');
await rd.bye(fail ? 1 : 0);
