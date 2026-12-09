// Pirates' checks, in order, each with its control. One set of checks for both builds of the game: the Lua port
// (this directory) and the C game it is a port of (../pirates-c). Prints one line per result; exit 1 when any failed.
//
//   node tests/run.mjs [check ...] [--build lua|c] [--gpu gl|webgpu]
// --build lua (the default) checks ../build/cart-wgpu/carts (Lua); --build c checks ../../pirates-c/build (C).
// No GPU: prompts (no button is named in the game's text), simcost (the native builds simulate the same race: the
//   same state in C and in Lua, tick for tick, with no GPU anywhere, and what a tick costs in each, printed; it
//   fails when the states differ or the Lua tick passes a wide bound).
// Through romdev (the cart, on GL and WebGPU): identity (the Lua cart's state hash against the C cart's, with a pad
//   schedule), jit (the JIT on and off: the same state and the same pictures), gates (the race replays: state and
//   picture, GL against WebGPU), review (grounding on both maps and every preset, idle captains, hulls, routes),
//   scenarios (wind, arcs, labels, the rules; and the same replies from both builds), newcomer (a first minute and
//   a half by the pad; a second seat left idle), text (sizes on every screen), contrast (every text against what is
//   behind it, 4.5:1), feel (no strobe on the race and the title; the camera never moves).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LUA = resolve(dirname(fileURLToPath(import.meta.url)), '..'), C = resolve(LUA, '../pirates-c'), REPO = resolve(LUA, '../..');
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes('--' + n) ? argv[argv.indexOf('--' + n) + 1] : d);
const build = opt('build', 'lua');
if (!['lua', 'c'].includes(build)) { console.error('--build lua|c'); process.exit(2); }
const ROOT = build === 'c' ? C : LUA, TREE = opt('tree', 'build');
const names = argv.filter((a, i) => !a.startsWith('--') && !['--build', '--gpu', '--tree'].includes(argv[i - 1]));
const gpus = argv.includes('--gpu') ? [opt('gpu')] : ['gl', 'webgpu'];
const gpuFlags = gpus.length === 1 ? ['--' + gpus[0]] : [];
const env = { ...process.env, CW_PROJECT_ROOT: ROOT };
const SDK = join(REPO, 'deps/cartwheel-sdk/linux-x64');
const cart = (root, app) => join(root, TREE, 'cart-wgpu/carts', app + '.wasc');
const node = (args, e = env) => spawnSync('node', args, { cwd: ROOT, stdio: 'inherit', env: e }).status;
const quiet = (args, e = env) => spawnSync('node', args, { cwd: ROOT, encoding: 'utf8', env: e, maxBuffer: 1 << 26 });
const luaFlag = build === 'lua' ? ['--lua'] : [];

const CHECKS = {
  // the SDK's prompt check over the game's text; its control is a file that names a button. It reads the string
  // literals of C files: the Lua files are handed to it under a .c name (a Lua string in double quotes reads the same)
  prompts() {
    const tool = join(SDK, 'tools/check-prompts.mjs');
    const dir = join(ROOT, 'out/prompts');
    mkdirSync(dir, { recursive: true });
    let files;
    if (build === 'c') files = ['src'];
    else files = readdirSync(LUA).filter((f) => f.endsWith('.lua')).map((f) => { const to = join(dir, f + '.c'); copyFileSync(join(LUA, f), to); return to; });
    const run = node([tool, ...files, join(LUA, 'main.cwscene')]);
    const ctl = join(dir, 'control.c');
    copyFileSync(join(LUA, 'tests/fixtures', build === 'c' ? 'prompt-control.c' : 'prompt-control.lua'), ctl);
    const c = quiet([tool, ctl]);
    if (c.status === 0) { console.log('FAIL prompts control: a file that names a button passed the check'); return 1; }
    console.log('ok   prompts control: a file that names a button fails the check, as it must');
    return run;
  },
  simcost: () => node([join(LUA, 'tests/simcost.mjs'), '--build', build]),
  // the Lua cart's state against the C cart's at several frames: the auto race, then two pad schedules on the game
  // (a Treasure Race sailed and fought by pad; a Cooperative Voyage with a second seat that joins and is left idle).
  // Control, which must fail: the Lua race against the C voyage (another schedule is another state).
  identity() {
    if (build === 'c') { console.log('skip identity: it compares the Lua cart with the C cart (--build lua)'); return 0; }
    const tool = join(REPO, 'tools/pirates-hash.mjs');
    let bad = 0;
    for (const gpu of gpus) {
      bad += node([tool, cart(C, 'pirates_auto'), cart(LUA, 'pirates_auto'), '--gpu', gpu, '--at', '120,600,1500,3600,7200', '--same']) ? 1 : 0;
      for (const s of ['race', 'voyage']) bad += node([tool, cart(C, 'pirates'), cart(LUA, 'pirates'), '--gpu', gpu, '--schedule', s, '--at', '60,120,600,1300,1800,2400,3000,3700', '--same']) ? 1 : 0;
      bad += node([tool, cart(C, 'pirates'), cart(LUA, 'pirates_auto'), '--gpu', gpu, '--at', '120,600', '--differ']) ? 1 : 0;
    }
    return bad ? 1 : 0;
  },
  jit: () => (build === 'c' ? (console.log('skip jit: the C build has none'), 0) : node([join(LUA, 'tests/jit.mjs'), '--cart', cart(LUA, 'pirates_auto'), ...gpuFlags])),
  gates: () => node([join(SDK, 'tests/gate.mjs'), '--hosts', 'romdev', '--gpu', gpus.length > 1 ? 'both' : gpus[0]]),
  review: () => node([join(LUA, 'tests/review.mjs'), '--cart', cart(ROOT, 'pirates'), ...gpuFlags, ...luaFlag]),
  scenarios: () => node([join(LUA, 'tests/scenarios.mjs'), '--cart', cart(ROOT, 'pirates'), ...gpuFlags, ...(build === 'lua' ? ['--against', cart(C, 'pirates')] : [])]),
  newcomer() {
    const a = node([join(LUA, 'tests/first-minute.mjs'), '--cart', cart(ROOT, 'pirates'), ...gpuFlags]);
    const b = node([join(LUA, 'tests/idle-seat.mjs'), '--cart', cart(ROOT, 'pirates'), ...gpuFlags]);
    return a || b;
  },
  // the engine's text size check over every screen, and its control: the same screens at half the text size
  text() {
    const tool = join(SDK, 'tools/check-text.mjs');
    let bad = 0;
    for (const gpu of gpus) bad += node([tool, 'tests/text.json', '--gpu', gpu]) ? 1 : 0;
    const c = quiet([tool, 'tests/text.json', '--gpu', 'gl', '--scales', '0.5']);
    if (c.status === 0) { console.log('FAIL text control: the screens at half text size passed: the check cannot see small text'); bad++; }
    else console.log('ok   text control: the screens at half text size fail, as they must');
    return bad ? 1 : 0;
  },
  contrast: () => node([join(LUA, 'tests/contrast.mjs'), '--cart', cart(ROOT, 'pirates'), '--scene-cart', cart(LUA, 'pirates'), ...gpuFlags]),
  feel() {
    const tool = join(SDK, 'tools/flash-check.mjs');
    let bad = 0;
    for (const gpu of gpus) {
      // a race at sea, cannon fire and the first rockfall; then the title from power-on, the sea behind the menu
      bad += node([tool, '--app', 'pirates_auto', '--frames', '1500', '--host', 'romdev', '--gpu', gpu, '--label', `pirates race (${gpu})`]) ? 1 : 0;
      bad += node([tool, '--app', 'pirates', '--frames', '1200', '--from', '2', '--host', 'romdev', '--gpu', gpu, '--label', `pirates title (${gpu})`]) ? 1 : 0;
    }
    bad += node([join(LUA, 'tests/camera.mjs'), '--cart', cart(ROOT, 'pirates_auto'), ...gpuFlags]) ? 1 : 0;
    return bad ? 1 : 0;
  },
};

const unknown = names.filter((n) => !CHECKS[n]);
if (unknown.length) { console.error(`unknown check(s): ${unknown.join(', ')} (checks: ${Object.keys(CHECKS).join(', ')})`); process.exit(2); }
const NO_CART = ['prompts', 'simcost'];
const picked = names.length ? names : Object.keys(CHECKS).filter((n) => n !== 'simcost');
if (picked.some((n) => !NO_CART.includes(n)) && !existsSync(cart(ROOT, 'pirates'))) { console.error(`no cart at ${cart(ROOT, 'pirates')}: ./build.sh`); process.exit(2); }
const failed = [];
for (const name of Object.keys(CHECKS)) {
  if (!picked.includes(name)) continue;
  console.log(`== ${name} (${build})`);
  if ((await CHECKS[name]()) !== 0) failed.push(name);
}
console.log(failed.length ? `FAILED (${build}): ${failed.join(', ')}` : `all checks ok (${build})`);
process.exit(failed.length ? 1 : 0);
