// Nothing floats: every thing on the table stands on the table, the chart or another thing (the `grounding` debug
// command: grounding.lua in the Lua port, the starter game's grounding.c in the C build), checked in the cart
// through romdev at two moments when nothing is in a hand or in the air:
//   - the start of the self-playing game, the HUD and its marks off (BK_NO_HUD: the wind under the cursor is not
//     lifted), the first computer still thinking: ten ships on the chart, five winds on the table;
//   - a finished game, two seconds after its last move (the result banner up): ships sunk during it lie beside the
//     chart.
// A piece lifted by the cursor or sailing is in the air on purpose and is not looked at: those frames are not checked.
// The CONTROL must fail: one standing thing (a corner of the chart's frame) is lifted 0.5 m (the debug request `set <path> position`) and the check
// must then report it floating.
//
//   node tests/grounding.mjs [--gpu gl|webgpu|gl,webgpu]      (TM_BUILD=lua|c picks the build)
import { openCart, call, gpusArg, BUILD, luaErrorCount } from './lib/romdev.mjs';

const TOL = 0.03;
let failed = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const floating = (g) => g.list.map((x) => `${x.path}${x.instance >= 0 ? ` instance ${x.instance}` : ''}: ${x.gap >= 999 ? 'nothing under it' : `${x.gap} m above what is under it`}`).join('\n     ');

for (const gpu of gpusArg(process.argv)) {
  // the start
  let h = await openCart('tramontane_auto', { gpu, tag: 'grounding' });
  try {
    await h.command('env BK_NO_HUD=1');
    await h.step(30 - h.frame);
    const s = await h.state();
    let g = await h.command(`grounding ${TOL}`);
    say(g.things >= 20 && !g.floating && s['game.phase'] === 1, g.floating ? `grounding ${BUILD} ${gpu}, the start: ${g.floating} of ${g.things} float:\n     ${floating(g)}`
      : `grounding ${BUILD} ${gpu}, the start (frame 30, phase ${s['game.phase']}): all ${g.things} things stand`);
    // the control: lift a thing the game never moves (a brass corner of the chart's frame), and the check must see it
    const victim = 'World/Corner0';
    const got = await h.command(`get ${victim} position`), pos = got.values ? got.values.position.value : got.value;
    const [x, y, z] = pos.replace(/^vec3\(/, '').match(/-?[\d.]+(e-?\d+)?/g).map(Number);
    await h.command(`set ${victim} position "vec3(${x}, ${y + 0.5}, ${z})"`);
    await h.step(1);
    const c = await h.command(`grounding ${TOL}`);
    const seen = c.floating === g.floating + 1 && c.list.some((t) => t.gap > 0.3);
    say(seen, seen ? `CONTROL ${BUILD} ${gpu}: ${victim} lifted 0.5 m is reported floating (${c.floating} of ${c.things}): caught` : `CONTROL ${BUILD} ${gpu} not caught: ${victim} lifted 0.5 m was not reported (${c.floating} floating)`);
  } catch (e) { say(false, `grounding ${BUILD} ${gpu}, the start: ${e.message}`); } finally { await h.close(); }
  // a finished game
  h = await openCart('tramontane_auto', { gpu, tag: 'grounding' });
  try {
    // to the frame the first game ends (one request: romdev stops the range there), then two seconds for the last
    // ship to finish sinking; the next game is set out five seconds after the end
    const r = await call('input', { op: 'sequence', steps: [{ input: { ports: [{}] }, frames: 2400 }], fields: ['game.phase'], stopWhen: { field: 'game.phase', equals: 4 } }, h.session, { timeoutMs: 900000 });
    await h.step(120);
    const s = await h.state();
    const g = await h.command(`grounding ${TOL}`);
    say(g.things >= 20 && !g.floating && s['game.phase'] === 4, g.floating ? `grounding ${BUILD} ${gpu}, a finished game: ${g.floating} of ${g.things} float:\n     ${floating(g)}`
      : `grounding ${BUILD} ${gpu}, a finished game (${r.framesRun + 120} frames in, phase ${s['game.phase']}, ${s['game.games']} played, ${s['game.ply']} plies): all ${g.things} things stand`);
  } catch (e) { say(false, `grounding ${BUILD} ${gpu}, a finished game: ${e.message}`); } finally { await h.close(); }
}
process.exit(failed || luaErrorCount() ? 1 : 0);
