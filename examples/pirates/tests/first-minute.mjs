// pirates on the cart through romdev, GL and WebGPU, by the pad: a new captain's first minute and a half. Player one
// starts a Cooperative Voyage from the title and sails as someone who has not learned the controls yet: the stick held
// forward with a slow turn one way and then the other, no cannons fired, nothing banked. The patrol and the merchant
// leave a voyage captain alone until it has banked once or fired first, and its harbor keeps it safe out to 15 m, so
// its hull must stay at 100 the whole time.
// Controls, which must fail: sw voyage_hunt 1 (the patrol hunts from the start, as it once did) must cost the same
// captain hull in the same frames. (A Treasure Race leg was dropped: one captain sailing this way is not shot there in
// 90 s either, so it could not show the voyage-only rule; the race's 7 m anchorage rule is unchanged in can_hit.)
// The 90 s sail is one input({op:'policy'}) request: the stick is set every 30 frames and the hull read at each look.
//   node tests/pirates-first-minute.mjs [--gl] [--webgpu] [--cart <path>]
import { romdev } from './lib/romdev.mjs';
import { mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), '..'), SESSION = process.env.PIRATES_SESSION || `pirates-first-minute-${process.pid}`, OUT = join(ROOT, 'out/first-minute');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const CART = resolve(arg('--cart', join(ROOT, 'build/cart-wgpu/carts/pirates.wasc')));
const BACKENDS = process.argv.includes('--gl') ? ['gl'] : process.argv.includes('--webgpu') ? ['webgpu'] : ['gl', 'webgpu'];
const rd = romdev({ session: SESSION, agent: process.env.ROMDEV_AGENT || 'pirates-gates' });
mkdirSync(OUT, { recursive: true });
let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); if (!ok) fail++; };

const FRAMES = 60 * 90, EVERY = 30;
/* the newcomer, run inside romdev every 30 frames: forward, with a slow turn one way and then the other (a person
   finding the stick); the hull read at each look is the one after the 30 frames before it */
function newcomer() {
  let minHp = 100, sunk = 0, was = 100, mode = null, humans = null;
  return (f, _h, t) => {
    if (t.look === 0) { mode = f['pirates.mode']; humans = f['pirates.humans']; }
    else {
      const hp = f['pirates.hp'][0];
      minHp = Math.min(minHp, hp);
      if (hp === 0 && was > 0) sunk++;
      was = hp;
    }
    return { ports: [{ axes: { lx: 0.45 * Math.sin(t.frame / 240), ly: -1 } }, {}], result: { minHp, sunk, was, mode, humans } };
  };
}

async function run(backend, tag, { pre }) {
  await rd.load(CART, backend);
  await rd.step(60);
  if (pre) await rd.cmd(pre);
  await rd.seq([[{ start: true }, 4], [{}, 8], [{}, 20]]);   /* "set sail" */
  const p = await rd.policy(newcomer, { fields: ['pirates.mode', 'pirates.humans', 'pirates.hp', 'pirates.bank', 'pirates.shots'], every: EVERY, maxFrames: FRAMES });
  if (p.framesRun !== FRAMES) { console.error(`the policy ran ${p.framesRun} frames of ${FRAMES} (${JSON.stringify(p.stopped)})`); await rd.bye(3); }
  /* the last stretch's hull is in the run's final fields (read after the last frame, as the last look would) */
  const r = { ...p.result };
  const hp = p.fields['pirates.hp'][0];
  r.minHp = Math.min(r.minHp, hp);
  if (hp === 0 && r.was > 0) r.sunk++;
  r.bank = p.fields['pirates.bank'][0];
  r.shots = +p.fields['pirates.shots'];
  await rd.shot(join(OUT, `${backend}-${tag}.png`));
  return r;
}

for (const backend of BACKENDS) {
  console.log(`--- ${backend}`);
  const v = await run(backend, 'voyage', {});
  check('a newcomer\'s first 90 s of the voyage: never shot', v.mode === 0 && v.humans === 1 && v.minHp === 100 && v.sunk === 0 && v.bank === 0,
    `mode ${v.mode}, ${v.humans} captain, lowest hull ${v.minHp}, sunk ${v.sunk}, banked ${v.bank}, shots in the match ${v.shots}`);
  const c = await run(backend, 'control-hunt', { pre: 'sw voyage_hunt 1' });
  check('control: sw voyage_hunt 1, the patrol hunts the same captain', c.mode === 0 && c.minHp < 100, `lowest hull ${c.minHp}, sunk ${c.sunk}`);
}
console.log(fail ? `${fail} FAILED` : 'all ok');
await rd.bye(fail ? 1 : 0);
