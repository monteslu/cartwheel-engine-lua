// Tramontane played through romdev on GL and on WebGPU, with pictures to look at.
//
//   node tests/play.mjs [--gpu gl|webgpu|gl,webgpu] [--out out/play-<build>]
//
// The title first, on a load of its own: "How to play" opens its page (the shell's screen 6) and right turns it to
// the second, "Credits" opens its page, and back returns to the title.
// Then one run per GPU (seats: a person on pad 1 as Crimson and a Normal CPU as Cobalt, seed 2026, whose deal has
// Crimson sail first; the switch read in the shell's menu tick):
//   - the how-to-play card is open at the start; confirm closes it;
//   - the pad: take the first wind (south), put it back (east), take it again, take the first ship, hop to another
//     square (right), sail (south);
//   - the CPU plays its reply through the pad's actions;
//   - the pointer: tap a wind (its ships light up), tap a ship (its squares light up, a ghost shows), tap a square;
//   - `replay`: the match so far replayed from its own input recording must reach the same state and input hash.
// Both GPUs must end in the same state hash at the same frame (the rules do not depend on the renderer).
// CONTROLS that must fail: the same replay with CW_TEST_SET_UNRECORDED=1 (the CPU's presses and the pointer picks,
// which the game turns into presses of its point action, left out of the recording) must not match; with no seats
// switch the title stays put (the menu tick is what starts a test match).
// Pictures: <out>/<gpu>-<step>.png. Which build: TM_BUILD=lua|c (tests/lib/romdev.mjs).
// In ranges (tests/lib/look.mjs): the old timelines, a tap or a hover are one input sequence each with their look, a
// wait is one step with its look, the replay's wait one input({op:'policy'}) looking as the old loop did.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openCart, gpusArg, ROOT, BUILD, luaErrorCount } from './lib/romdev.mjs';
import { looker } from './lib/look.mjs';

const argv = process.argv.slice(2);
const outIdx = argv.indexOf('--out');
const OUT = resolve(ROOT, outIdx >= 0 ? argv[outIdx + 1] : `out/play-${BUILD}`);
mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };

// the title's pages, on a load of their own (the seats switch is read on every menu tick, so a play run sends it first)
async function titlePages(gpu) {
  const h = await openCart('tramontane', { gpu, seed: 1, tag: `${gpu}-title` });
  const d = await looker(h, ['shell.', 'game.help_page']);
  const sh = () => { const s = d.F; return { screen: s['shell.screen'], page: s['shell.page'], help_page: s['game.help_page'] }; };
  const shot = async (name) => h.shot(join(OUT, `${gpu}-${name}.png`));
  try {
    /* down to How to play, open, turn to its second page, back; down to Credits, open, back */
    await d.step(40);
    let t = await sh();
    check(t.screen === 1, `${gpu}: the title shows with no test switch (screen ${t.screen})`);
    await d.plan([[5, 'down'], [20, 'south']], 50);
    t = await sh();
    check(t.screen === 6 && t.page === 0, `${gpu}: How to play opens its page (screen ${t.screen}, page ${t.page})`);
    await shot('0-how-to-play');
    await d.plan([[5, 'right']], 30);
    t = await sh();
    check(t.screen === 6 && t.help_page === 1, `${gpu}: right turns How to play to its second page (screen ${t.screen}, help page ${t.help_page})`);
    await shot('0-how-to-play-2');
    await d.plan([[5, 'east'], [25, 'down'], [40, 'south']], 70);
    t = await sh();
    check(t.screen === 6 && t.page === 1, `${gpu}: Credits opens its page (screen ${t.screen}, page ${t.page})`);
    await shot('0-credits');
    await d.plan([[5, 'east']], 30);
    t = await sh();
    check(t.screen === 1, `${gpu}: back returns to the title (screen ${t.screen})`);
  } finally {
    await h.close();
  }
}

async function play(gpu, { control = '' } = {}) {
  const h = await openCart('tramontane', { gpu, seed: 1, tag: `${gpu}${control ? `-${control}` : ''}` });
  let d;
  const g = () => d.s;
  const shot = async (name) => { if (!control) await h.shot(join(OUT, `${gpu}-${name}.png`)); };
  try {
    const sw = { set: ' CW_TEST_SET_UNRECORDED=1', pointer: ' CW_TEST_POINTER_UNRECORDED=1' }[control] ?? '';
    await h.command(control === 'nostart' ? 'env TRAMONTANE_SEED=2026' : `env TRAMONTANE_SEATS=p:c1 TRAMONTANE_SEED=2026${sw}`);
    d = await looker(h, ['game.', 'cw.three', 'shell.', 'bk.'], { map: (F) => { const o = {}; for (const k in F) if (k.startsWith('game.') || k.startsWith('cw.three')) o[k.slice(k.indexOf('.') + 1)] = F[k]; return o; } });
    if (control === 'nostart') {
      await d.step(60);
      const sc = d.F['shell.screen'];
      check(sc === 1, `CONTROL ${gpu}: with no seats switch the title stays (screen ${sc}): caught`);
      return null;
    }
    let s = await d.step(60);
    check(s.help === 1 && s.turn === 0 && s.ply === 0, `${gpu}: the match opens on the how-to card, Crimson to move (help ${s.help}, turn ${s.turn})`);
    await shot('1-card');
    s = await d.plan([[5, 'south'], [25, 'south'], [45, 'east'], [65, 'south'], [85, 'south'], [105, 'right']], 120);
    check(s.help === 0 && s.phase === 3, `${gpu}: card closed, a wind taken, put back and taken again, a ship taken (phase ${s.phase})`);
    await shot('2-ghost');
    s = await d.plan([[5, 'south']], 40);
    check(s.human_moves === 1 && s.turn === 1 && s.ply === 1, `${gpu}: sailed with the pad (human moves ${s.human_moves}, ply ${s.ply})`);
    s = await d.step(420);
    check(s.cpu_moves === 1 && s.turn === 0 && s.ply === 2, `${gpu}: the CPU replied through the pad's actions (cpu moves ${s.cpu_moves}, ply ${s.ply})`);
    await shot('3-after-cpu');
    /* the pointer: tap the first wind, the first lit ship, then the first lit square */
    const k = (h.loaded.fbWidth || 1280) / 1280; /* canvas px (1280 wide) to the cart's pixels */
    const pt = async (i, frames = 12) => {
      const px = (await g()).pick_px;
      const x = Math.round(px[2 * i] * k), y = Math.round(px[2 * i + 1] * k);
      await d.tap(x, y, frames);
    };
    await pt(0, 30);
    s = await g();
    check(s.phase === 2 && s.pointer_picks === 1, `${gpu}: a tap on a wind takes it (phase ${s.phase}, pointer picks ${s.pointer_picks})`);
    await pt(0, 30);
    s = await g();
    check(s.phase === 3 && s.pointer_picks === 2, `${gpu}: a tap on a lit ship takes it (phase ${s.phase}, pointer picks ${s.pointer_picks})`);
    await shot('4-pointer-target');
    await pt(0, 40);
    s = await g();
    check(s.human_moves === 2 && s.ply === 3 && s.pointer_picks === 3, `${gpu}: a tap on a lit square sails there (human moves ${s.human_moves}, ply ${s.ply})`);
    s = await d.step(420);
    await shot('5-later');
    check(s['three.missing'] === 0, `${gpu}: every draw state has its program (missing ${s['three.missing']})`);
    const hash = s.state_hash, frame = d.F['cw.frame'];
    await h.command('replay');
    /* a look now and every 300 frames, 6 at most (one request) */
    s = await d.until('(s) => !!s.replay_done', { every: 300, limit: 1800 });
    if (control) check(s.replay_done === 1 && !(s.replay_match && s.replay_hash_match), `${gpu} CONTROL: with ${control === 'set' ? 'set actions' : 'the pointer'} left out of the recording the replay differs (state ${s.replay_match}, input ${s.replay_hash_match}): caught`);
    else check(s.replay_done === 1 && s.replay_match === 1 && s.replay_hash_match === 1, `${gpu}: the replay reaches the same state and input hash (done ${s.replay_done}, state ${s.replay_match}, input ${s.replay_hash_match})`);
    return { hash, frame };
  } finally {
    await h.close();
  }
}

const gpus = gpusArg(process.argv);
const runs = {};
for (const gpu of gpus) { await titlePages(gpu); runs[gpu] = await play(gpu); }
if (runs.gl && runs.webgpu) check(runs.gl.hash === runs.webgpu.hash && runs.gl.frame === runs.webgpu.frame, `GL and WebGPU end in the same state (${runs.gl.hash} at frame ${runs.gl.frame}, ${runs.webgpu.hash} at ${runs.webgpu.frame})`);
for (const control of ['set', 'nostart']) await play(gpus[0], { control });
console.log(failed ? `${failed} failed` : `tramontane play (${BUILD}): all passed`);
process.exit(failed || luaErrorCount() ? 1 : 0);
