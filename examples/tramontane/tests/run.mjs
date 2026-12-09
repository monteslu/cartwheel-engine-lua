// Every check of Tramontane, for the Lua port and for the C game beside it: the same scripts, the same gates, the
// same frames. One line per result; exit 1 when any failed.
//
//   node tests/run.mjs [check ...] [--build lua|c|both] [--gpu gl|webgpu|both]
//
// Checks that need no GPU (`static` runs them all):
//   rules     the C rules tests; the Lua rules print the C rules' lines over random games; the move tree counted
//             and timed in both; control: one rule changed (tests/rules.mjs)
//   search    the Lua rules under the engine's search beside the C rules: the player's search binding, the same
//             move after the same positions, every rule compiled, the time held under a bound; controls (tests/search.mjs)
//   prompts   no text names a button (the SDK's check-prompts over each build's sources); control: a file that does
//   contrast-selftest   the contrast measurement on drawn frames, with its controls
// Checks through romdev (ROMDEV_URL), each for the build(s) asked, on GL and on WebGPU (`gpu` runs them all):
//   identity  the Lua game's state hash is the C game's, frame for frame; control: one rule changed (both builds: once)
//   gates     the game's gates (tests/gates.json, the SDK's gate runner): a computer plays a whole game through the
//             pad's actions, an idle seat, a newcomer finishes a game from what the screen shows, every sound,
//             tooltips for every thing, the rules card growing from its hint; each with its control, GL against WebGPU
//   play      the title's pages, the pad, the computer's reply, the pointer, a replay of the match; controls
//   moves     every kind of move by pad and by pointer; control
//   contrast  every HUD text at 4.5:1 on real frames, the card faces, the scene; controls
//   flash     no strobe: play and the rules card against the flash rules; control (a strobe)
//   grounding nothing floats; control (a ship lifted)
//   text      the text size floor on every screen; control (half size)
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), REPO = resolve(ROOT, '../..'), C = resolve(ROOT, '../tramontane-c');
const SDK = join(REPO, 'deps/cartwheel-sdk/linux-x64');
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const names = argv.filter((a, i) => !a.startsWith('--') && !['--build', '--gpu'].includes(argv[i - 1]));
const builds = opt('build', 'both') === 'both' ? ['lua', 'c'] : [opt('build')];
const gpuOpt = opt('gpu', 'both'), gpus = gpuOpt === 'both' ? ['gl', 'webgpu'] : [gpuOpt];
const dir = (b) => (b === 'c' ? C : ROOT);
let failed = 0;
const node = (args, env = {}) => { const r = spawnSync('node', args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } }); if (r.status !== 0) failed++; return r.status; };
const quiet = (args, env = {}) => spawnSync('node', args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
const each = (script, extra = []) => { for (const b of builds) node([script, ...extra, '--gpu', gpus.join(',')], { TM_BUILD: b }); };

const CHECKS = {
  rules: () => node(['tests/rules.mjs', '--json', 'out/rules.json']),
  search: () => node(['tests/search.mjs', '--json', 'out/search.json']),
  prompts() {
    const tool = join(SDK, 'tools/check-prompts.mjs');
    // the tool reads the string literals of C files: the Lua files are handed to it under a .c name (a Lua string in
    // double quotes reads the same)
    const asC = (files, from = ROOT) => {
      const out = join(ROOT, 'out/prompts');
      mkdirSync(out, { recursive: true });
      return files.map((f) => { const to = join(out, f.replace(/[\\/]/g, '_') + '.c'); copyFileSync(join(from, f), to); return to; });
    };
    const lua = [...readdirSync(ROOT).filter((f) => f.endsWith('.lua')), ...readdirSync(join(ROOT, 'boardkit')).map((f) => 'boardkit/' + f)];
    for (const b of builds) {
      const st = node([tool, ...(b === 'lua' ? asC(lua) : [join(C, 'src'), join(C, 'boardkit')]), join(dir(b), b === 'lua' ? 'main.cwscene' : 'assets/main.cwscene')]);
      if (st === 0) console.log(`ok   prompts (${b}): no text names a button`);
    }
    const c = quiet([tool, ...asC(['tests/fixtures/prompt-control.lua'])]);
    if (c.status === 0) { failed++; console.log('FAIL prompts control: a file that names a button passed the check'); }
    else console.log('ok   prompts control: a file that names a button fails the check, as it must');
  },
  'contrast-selftest': () => node(['tests/contrast.mjs', '--selftest']),
  identity: () => node(['tests/identity.mjs', '--gpu', gpus.join(','), '--json', 'out/identity.json']),
  gates() {
    const gates = JSON.parse(readFileSync(join(ROOT, 'tests/gates.json'), 'utf8'));
    for (const b of builds) {
      node([join(SDK, 'tests/gate.mjs'), '--hosts', 'romdev', '--gpu', gpus.length > 1 ? 'both' : gpus[0], '--gates-file', join(ROOT, 'tests/gates.json')], { CW_PROJECT_ROOT: dir(b) });
      // what the gate runner does not look at, from the state each gate's run ended in: no draw state without a
      // program; and for the Lua build no Lua error (a cart that hit one runs on and says so on screen) and no
      // program built while the game ran (every state it draws is in the player's tables)
      let seen = 0;
      const bad = [];
      for (const g of gates) for (const gpu of gpus) {
        const f = join(dir(b), 'out/gate', `${g.name}.romdev-${gpu}.json`);
        if (!existsSync(f)) continue;
        const st = JSON.parse(readFileSync(f, 'utf8'));
        seen++;
        if (st['cw.three.missing']) bad.push(`${g.name} ${gpu}: ${st['cw.three.missing']} draw state(s) without a program (${st['cw.three.missing_states']})`);
        if (b === 'lua' && st['lua.errors']) bad.push(`${g.name} ${gpu}: ${st['lua.errors']} Lua error(s)`);
        if (b === 'lua' && st['lua.programs_built']) bad.push(`${g.name} ${gpu}: ${st['lua.programs_built']} program(s) built while the game ran (${String(st['lua.programs_built_states']).trim().replace(/\n/g, ', ')})`);
      }
      if (bad.length || !seen) { failed++; console.log(`FAIL gates (${b}): ${seen ? bad.join('\n     ') : 'no gate left its state in out/gate'}`); }
      else console.log(`ok   gates (${b}): over ${seen} runs every draw state has its program${b === 'lua' ? ', no Lua error, no program built while the game ran' : ''}`);
    }
  },
  play: () => each('tests/play.mjs'),
  moves: () => each('tests/moves.mjs'),
  contrast() { for (const b of builds) for (const g of gpus) node(['tests/contrast.mjs', '--gpu', g], { TM_BUILD: b }); },
  flash: () => each('tests/flash.mjs'),
  grounding: () => each('tests/grounding.mjs'),
  text() {
    const tool = join(SDK, 'tools/check-text.mjs'), screens = join(ROOT, 'tests/text.json');
    for (const b of builds) {
      for (const g of gpus) node([tool, screens, '--gpu', g], { CW_PROJECT_ROOT: dir(b) });
      const c = quiet([tool, screens, '--gpu', gpus[0], '--scales', '0.5'], { CW_PROJECT_ROOT: dir(b) });
      if (c.status === 0) { failed++; console.log(`FAIL text control (${b}): the screens at half text size passed: the check cannot see small text`); }
      else console.log(`ok   text control (${b}): the screens at half text size fail, as they must`);
    }
  },
};
const GROUPS = { static: ['rules', 'search', 'prompts', 'contrast-selftest'], gpu: ['identity', 'gates', 'play', 'moves', 'contrast', 'flash', 'grounding', 'text'] };
const list = (names.length ? names : ['static', 'gpu']).flatMap((n) => GROUPS[n] || [n]);
for (const n of list) {
  if (!CHECKS[n]) { console.error(`unknown check ${n} (${Object.keys(CHECKS).join(', ')}; groups: static, gpu)`); process.exit(2); }
  console.log(`== ${n} (${n in { rules: 1, search: 1, 'contrast-selftest': 1, identity: 1 } ? 'both builds' : builds.join(', ')}) ==`);
  CHECKS[n]();
}
console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);
