// Tramontane: every kind of move through the real input, on the pad AND the pointer, in the cart through romdev.
//
//   node tests/moves.mjs [--gpu gl|webgpu|gl,webgpu] [--out out/moves-<build>]
//
// The kinds: a sail onto open water, a sinking (onto an enemy ship), the flagship into the other harbour (a win), and
// the pass (giving a wind away, only when no ship can sail). Seats: people on pads 1 and 2. The debug command
// `setup` puts a test position on the chart with Crimson to choose ("moves": Crimson holds Tramontane, whose
// forward arrow takes its flagship into Cobalt's harbour, and Zephyr, whose forward arrow takes a cutter onto a Cobalt
// cutter and whose side arrows reach open water; "pass": Crimson's ships fill Cobalt's home row and no wind it holds
// can move one). For each kind and each input the test sets the position up and enters the move, finding each pick
// by what the screen shows (game.pick_code: a wind, a ship's square, a square's kind):
//   - the pad: the shoulder steps the cursor through the lit picks (one press a call, as a player looks), choose
//     takes the pick;
//   - the pointer: a tap on the wind, a tap on the ship, a tap on the square.
// After each move the count of that kind (game.person_kinds) must have gone up by one and no other.
// CONTROL that must fail: a sail checked as a sinking; the sinking count does not move, so the check must report it.
// In ranges: the pad's walk to a pick (a press and a look each) is one policy bot inside romdev (tests/lib/bot.mjs), a tap
// one input sequence with its look, a wait one step with its look (tests/lib/look.mjs).
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openCart, gpusArg, ROOT, BUILD, luaErrorCount } from './lib/romdev.mjs';
import { looker } from './lib/look.mjs';
import { PAD_SRC, runBot } from './lib/bot.mjs';
import { tipHover } from './lib/tiphover.mjs';

const argv = process.argv.slice(2);
const outIdx = argv.indexOf('--out');
const OUT = resolve(ROOT, outIdx >= 0 ? argv[outIdx + 1] : `out/moves-${BUILD}`);
mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };

const SAIL = 0, SINK = 1, HARBOUR = 2, PASS = 3;
const KINDS = ['sail onto open water', 'sink an enemy ship', 'lead boat into the other harbour', 'give a wind away'];
const TRAMONTANE = 0, ZEPHYR = 13;
const SQ = (x, y) => y * 5 + x;
// what each kind needs: the wind, the ship's square (none for a pass), the square's kind
const WANT = {
  [SAIL]: { wind: ZEPHYR, ship: SQ(1, 0), target: 1000 + SAIL },
  [SINK]: { wind: ZEPHYR, ship: SQ(1, 0), target: 1000 + SINK },
  [HARBOUR]: { wind: TRAMONTANE, ship: SQ(2, 2), target: 1000 + HARBOUR },
  [PASS]: { wind: -1 },
};
const drove = (before, after, k) => after.every((v, i) => v === before[i] + (i === k ? 1 : 0));

/* the pad: the shoulder steps the cursor through the lit picks until it is on A.i (a look after each press, A.max presses
 * at most), then choose (A.confirm): a policy bot inside romdev (tests/lib/bot.mjs), one request */
const PAD_PICK = `${PAD_SRC}
function* main(A, f, R) {
  let F = f;
  for (let n = 0; n < A.max && F['game.cursor'] !== A.i; n++) F = yield { steps: pressSteps('r', 12) };
  R.ok = F['game.cursor'] === A.i;
  if (R.ok && A.confirm) yield { steps: pressSteps('south', 20) };
}`;

async function run(gpu) {
  const h = await openCart('tramontane', { gpu, seed: 1, tag: `${gpu}-moves` });
  let d;
  const g = () => d.s;
  const k = (h.loaded.fbWidth || 1280) / 1280;
  const padWalk = async (i, max, confirm) => {
    const r = await runBot(h, { src: PAD_PICK, args: { i, max, confirm }, fields: d.names, maxFrames: (max + 1) * 20 });
    d.F = r.fields;
    return !!r.result.ok;
  };
  const pick = async (how, i) => {
    if (how === 'pad') return padWalk(i, 40, true);
    const px = g().pick_px;
    await d.tap(Math.round(px[2 * i] * k), Math.round(px[2 * i + 1] * k), 20);
    return true;
  };
  const find = (s, want) => s.pick_code.findIndex((c, i) => i < s.picks && c >= 0 && want(c));
  let s;
  try {
    await h.command('env TRAMONTANE_SEATS=p:p TRAMONTANE_SEED=2026');
    d = await looker(h, ['game.'], { strip: 'game.' });
    s = await d.step(60);
    check(s.phase === 1 && s.turn === 0, `${gpu}: a match of two people is in play, Crimson to move (phase ${s.phase}, turn ${s.turn})`);
    await h.command('setup moves'); /* the card closed, Crimson to choose */
    await d.step(10);
    await tipHover(h, check, `${gpu}: the Cobalt panel`, 0.88, 0.09);
    const enter = async (how, kind) => {
      await h.command(`setup ${kind === PASS ? 'pass' : 'moves'}`);
      s = await d.step(10);
      const before = [...s.person_kinds];
      const w = WANT[kind];
      const wi = find(s, (c) => c >= 100 && c < 200 && (w.wind < 0 || c === 100 + w.wind));
      if (wi < 0 || !(await pick(how, wi))) return { ok: false, before, after: before, why: `no lit wind for it (${s.pick_code.slice(0, s.picks)})` };
      if (kind !== PASS) {
        s = g();
        const si = find(s, (c) => c === w.ship);
        if (s.phase !== 2 || si < 0 || !(await pick(how, si))) return { ok: false, before, after: before, why: `no lit ship for it (phase ${s.phase}, ${s.pick_code.slice(0, s.picks)})` };
        s = g();
        const ti = find(s, (c) => c === w.target);
        if (s.phase !== 3 || ti < 0) return { ok: false, before, after: before, why: `no lit square for it (phase ${s.phase}, ${s.pick_code.slice(0, s.picks)})` };
        if (kind === SINK && how === 'pad') {
          /* the cursor on the red square, the ghost over the ship it would sink */
          await padWalk(ti, 10, false);
          await h.shot(join(OUT, `${gpu}-sink-ghost.png`));
        }
        if (!(await pick(how, ti))) return { ok: false, before, after: before, why: 'the square could not be reached' };
      }
      s = await d.step(40);
      return { ok: drove(before, s.person_kinds, kind), before, after: s.person_kinds, why: '' };
    };
    for (const how of ['pad', 'pointer'])
      for (const kind of [SAIL, SINK, HARBOUR, PASS]) {
        const r = await enter(how, kind);
        check(r.ok, `${gpu} ${how}: ${KINDS[kind]} (kinds ${r.before} -> ${r.after}) ${r.why}`);
        if (kind === HARBOUR) {
          s = g();
          check(s.result === 1 && s.end_reason === 2, `${gpu} ${how}: the harbour wins the game for Crimson (result ${s.result}, reason ${s.end_reason})`);
          await h.shot(join(OUT, `${gpu}-${how}-harbour.png`));
        }
      }
    /* the control: a sail, checked as a sinking */
    const r = await enter('pad', SAIL);
    check(r.ok, `${gpu}: the control's move was a sail (kinds ${r.before} -> ${r.after})`);
    check(!drove(r.before, r.after, SINK), `${gpu} CONTROL: a sail checked as a sinking is reported: caught`);
  } finally {
    await h.close();
  }
}

for (const gpu of gpusArg(process.argv)) await run(gpu);
console.log(failed ? `${failed} failed` : `tramontane moves (${BUILD}): all passed`);
process.exit(failed || luaErrorCount() ? 1 : 0);
