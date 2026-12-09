// Tramontane in Lua plays the C game, tick for tick: the debug field game.state_hash (the engine's hash over the whole
// match: the chart, the winds, the history of positions, the cursor, the phase, the counts) is the same number in the
// C cart and the Lua cart at every frame compared, on GL and on WebGPU. Two runs:
//   - the self-playing carts (a Hard computer against a Normal one, every move found by the engine's search over the
//     game's rules and entered through the pad's actions): five frames through the first three games;
//   - a person's seat driven by a fixed schedule of pad presses (tests/input/person.json: a press every 12 frames from
//     a fixed cycle of confirm, back, the shoulders, the d-pad and help) against a Normal computer.
// And the two carts draw the same screens: at the last frame of each run (a table mid-game with the HUD; a person's
// turn with its marks, prompt bar and tooltip) the pictures differ in at most PICTURE_MAX of their pixels by more than
// 16 levels.
// CONTROLS that must fail: the Lua cart with one rule changed (tramontane_rulectl_auto, tests/fixtures/rule_control.lua)
// must NOT match the C cart's state (the rule is when a sinking is recorded: it changes the match's history, not what
// is drawn, so its picture proves nothing); and the picture of another seed's game must NOT be the C picture.
//
//   node tests/identity.mjs [--gpu gl|webgpu|gl,webgpu] [--json out/identity.json]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openCart, gpusArg, ROOT, sdkTools, luaErrorCount } from './lib/romdev.mjs';
const { readImage, diffImages } = await import(join(sdkTools(), 'lib/png.mjs'));
const PICTURE_MAX = 0.002;

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const AUTO_AT = [300, 600, 900, 1500, 2400];
const PERSON = JSON.parse(readFileSync(join(ROOT, 'tests/input/person.json'), 'utf8'));
const PERSON_AT = [120, 400, 800, 1200, 1500];
const FIELDS = ['game.state_hash', 'game.ticks', 'game.ply', 'game.games', 'game.wins', 'game.cpu_moves', 'game.human_moves', 'game.phase', 'game.cursor'];
let failed = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };

const OUT = join(ROOT, 'out/identity');
mkdirSync(OUT, { recursive: true });
async function trace(build, app, gpu, at, { env = '', timeline = null, shot = '' } = {}) {
  const h = await openCart(app, { gpu, build, tag: 'identity' });
  const rows = [];
  try {
    if (env) await h.command(`env ${env}`);
    for (const f of at) {
      await h.schedule(timeline || [], f);
      const s = await h.state();
      if (build === 'lua' && s['lua.errors']) throw new Error(`the Lua cart reports ${s['lua.errors']} error(s) by frame ${f}: ${JSON.stringify(await h.command('lua_errors').catch((e) => e.message))}`);
      rows.push(Object.fromEntries(FIELDS.map((k) => [k, s[k]])));
    }
    if (shot) { rows.shot = join(OUT, `${gpu}-${shot}-${build}.png`); await h.shot(rows.shot); }
  } finally { await h.close(); }
  return rows;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const report = {};
for (const gpu of gpusArg(process.argv)) {
  // the self-playing carts, and the control beside them
  const [c, lua, ctl] = await Promise.all([trace('c', 'tramontane_auto', gpu, AUTO_AT, { shot: 'auto' }), trace('lua', 'tramontane_auto', gpu, AUTO_AT, { shot: 'auto' })])
    .then(async (two) => [...two, await trace('lua', 'tramontane_rulectl_auto', gpu, AUTO_AT)]);
  const picture = (a, b) => { const d = diffImages(readImage(a), readImage(b)); return d.comparable ? d.gt16 : 1; };
  const pa = picture(c.shot, lua.shot);
  say(pa <= PICTURE_MAX, `identity ${gpu}, self-playing: the Lua picture at frame ${AUTO_AT[AUTO_AT.length - 1]} differs from the C picture in ${(pa * 100).toFixed(3)}% of its pixels (at most ${PICTURE_MAX * 100}%)`);
  AUTO_AT.forEach((f, i) => say(same(c[i], lua[i]) && c[i]['game.state_hash'] !== undefined && c[i]['game.ticks'] > 0,
    `identity ${gpu}, self-playing, frame ${f}: Lua ${JSON.stringify(lua[i])}${same(c[i], lua[i]) ? ' = C' : ` != C ${JSON.stringify(c[i])}`}`));
  const moved = new Set(c.map((r) => r['game.state_hash'])).size;
  say(moved >= 4, `identity ${gpu}: the hash moves with the game (${moved} different values over ${AUTO_AT.length} frames, ${c[c.length - 1]['game.games']} games played)`);
  const at = AUTO_AT.findIndex((_, i) => !same(c[i], ctl[i]));
  say(at >= 0, at >= 0 ? `CONTROL ${gpu}: with one rule changed the Lua game leaves the C game by frame ${AUTO_AT[at]} (hash ${ctl[at]['game.state_hash']}, C ${c[at]['game.state_hash']}): caught`
    : `CONTROL ${gpu} not caught: the Lua game with one rule changed matches the C game at every frame`);
  // a person's seat on a fixed schedule of presses
  const env = 'TRAMONTANE_SEATS=p:c1 TRAMONTANE_SEED=2026';
  const [pc, pl] = await Promise.all([trace('c', 'tramontane', gpu, PERSON_AT, { env, timeline: PERSON, shot: 'person' }), trace('lua', 'tramontane', gpu, PERSON_AT, { env, timeline: PERSON, shot: 'person' })]);
  // a person's turn that nobody plays, two seconds in: the marks, the prompt bar, the tooltip of the wind under the cursor
  const still = 'TRAMONTANE_SEATS=p:c1 TRAMONTANE_SEED=2026 TRAMONTANE_HELP=0';
  const [sc, sl] = await Promise.all([trace('c', 'tramontane', gpu, [150], { env: still, shot: 'turn' }), trace('lua', 'tramontane', gpu, [150], { env: still, shot: 'turn' })]);
  const pp = picture(pc.shot, pl.shot), ps = picture(sc.shot, sl.shot);
  say(pp <= PICTURE_MAX, `identity ${gpu}, a person's presses: the Lua picture at frame ${PERSON_AT[PERSON_AT.length - 1]} differs from the C picture in ${(pp * 100).toFixed(3)}% of its pixels (at most ${PICTURE_MAX * 100}%)`);
  say(ps <= PICTURE_MAX && same(sc[0], sl[0]), `identity ${gpu}, a person's turn with its tooltip: the Lua picture differs from the C picture in ${(ps * 100).toFixed(3)}% of its pixels (at most ${PICTURE_MAX * 100}%), the same state`);
  const other = await trace('lua', 'tramontane', gpu, [150], { env: still.replace('SEED=2026', 'SEED=2027'), shot: 'turn-control' });
  const po = picture(sc.shot, other.shot);
  say(po > PICTURE_MAX, po > PICTURE_MAX ? `CONTROL ${gpu}: the picture of another seed's deal differs from the C picture in ${(po * 100).toFixed(2)}% of its pixels: caught` : `CONTROL ${gpu} not caught: another seed's picture is the C picture`);
  PERSON_AT.forEach((f, i) => say(same(pc[i], pl[i]) && pc[i]['game.state_hash'] !== undefined,
    `identity ${gpu}, a person's presses, frame ${f}: Lua ${JSON.stringify(pl[i])}${same(pc[i], pl[i]) ? ' = C' : ` != C ${JSON.stringify(pc[i])}`}`));
  const last = pc[pc.length - 1];
  say(last['game.human_moves'] >= 3 && last['game.cpu_moves'] >= 2, `identity ${gpu}: the schedule plays (${last['game.human_moves']} moves by the person, ${last['game.cpu_moves']} by the computer)`);
  report[gpu] = { auto: { at: AUTO_AT, c, lua, control: ctl }, person: { at: PERSON_AT, c: pc, lua: pl } };
}
if (opt('json')) {
  mkdirSync(dirname(resolve(opt('json'))), { recursive: true });
  writeFileSync(resolve(opt('json')), JSON.stringify(report, null, 1));
}
console.log(failed ? `${failed} failed` : 'tramontane identity: all passed');
process.exit(failed || luaErrorCount() ? 1 : 0);
