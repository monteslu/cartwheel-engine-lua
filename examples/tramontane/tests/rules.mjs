// Tramontane's rules, C and Lua side by side, with no GPU:
//   - the C game's own rules tests (examples/tramontane-c/tests/test_rules.c, built natively: perft with undo round
//     trips, every wind for both fleets, both wins, the pass, the deal, the repetition draw, random and seeded CPU
//     games, each with a control that must come out the other way);
//   - the same seeded random games through the C rules (tests/trace.c) and through the Lua rules (tests/lua/trace.lua
//     under tools/luarun.mjs, the player's Lua as a plain interpreter): every position's legal moves, key, search key,
//     values, move ordering and repetition count must be the same lines;
//   - a move tree of PERFT plies counted and timed in both: the same leaves, and the Lua time over the C time held
//     under tests/bounds.json's rules.perft_ratio_max (a native C program against the interpreter in WebAssembly, no
//     JIT: a trend to watch, not what a cart does. The carts' frame times are tests/timing.mjs, through a GPU host).
// CONTROL that must fail: the Lua rules with one rule changed (tests/fixtures/rule_control.lua) must NOT print the C
// lines.
//
//   node tests/rules.mjs [--games 300] [--perft 6] [--json out/rules.json]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), REPO = resolve(ROOT, '../..'), C = resolve(ROOT, '../tramontane-c');
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const games = opt('games', '300'), depth = opt('perft', '6');
const bounds = JSON.parse(readFileSync(join(ROOT, 'tests/bounds.json'), 'utf8')).rules;
let failed = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };

// the C rules programs, built natively against the engine SDK for this machine
const sdk = join(REPO, 'deps/cartwheel-sdk/linux-x64/lib/cmake/cartwheel');
if (!existsSync(sdk)) { console.error(`FAIL no ${sdk}: run ./build.sh (it fetches the engine SDK)`); process.exit(1); }
const bdir = join(C, 'build/native');
let b = spawnSync('cmake', ['-S', C, '-B', bdir, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', `-Dcartwheel_DIR=${sdk}`], { encoding: 'utf8' });
if (b.status === 0) b = spawnSync('ninja', ['-C', bdir, 'tramontane_test_rules', 'tramontane_trace'], { encoding: 'utf8' });
if (b.status !== 0) { console.error(`FAIL building the C rules tests\n${b.stdout}${b.stderr}`); process.exit(1); }

// 1. the C game's own rules tests
const t = spawnSync(join(bdir, 'tramontane_test_rules'), ['0'], { encoding: 'utf8', timeout: 900000 });
const tout = `${t.stdout || ''}${t.stderr || ''}`, controls = (tout.match(/^CONTROL .* caught$/gm) || []).length;
say(t.status === 0 && controls > 0, `C rules tests: ${t.status === 0 ? `pass, ${controls} of their controls caught` : `exit ${t.status ?? t.signal}\n${tout.slice(-1500)}`}`);

// 2. the same games through both
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 << 20, timeout: 900000 });
  if (r.status !== 0) { console.error(`FAIL ${cmd} ${args.join(' ')}: exit ${r.status ?? r.signal}\n${(r.stderr || '').slice(-1500)}`); process.exit(1); }
  const lines = r.stdout.trimEnd().split('\n'), p = /^perft (\d+) (\d+) ([\d.]+)$/.exec(lines[lines.length - 1]);
  return { lines: p ? lines.slice(0, -1) : lines, perft: p ? { depth: +p[1], leaves: +p[2], ms: +p[3] } : null };
};
const luarun = join(REPO, 'tools/luarun.mjs'), trace = join(ROOT, 'tests/lua/trace.lua');
const c = run(join(bdir, 'tramontane_trace'), [games, depth]);
const lua = run(process.execPath, [luarun, trace, ROOT, games, depth]);
let at = -1;
for (let i = 0; i < Math.max(c.lines.length, lua.lines.length) && at < 0; i++) if (c.lines[i] !== lua.lines[i]) at = i;
say(at < 0 && c.lines.length > 1000, at < 0 ? `the Lua rules print the C rules' ${c.lines.length} lines over ${games} random games (moves, keys, values, ordering, repetitions, undo)`
  : `the Lua rules differ from the C rules at line ${at + 1}:\n     C   ${c.lines[at]}\n     Lua ${lua.lines[at]}`);
say(!c.lines.includes('UNDO MISMATCH') && !lua.lines.includes('UNDO MISMATCH'), 'every move taken back restores the position, in both');

// 3. the move tree, counted and timed
const ratio = lua.perft.ms / c.perft.ms;
say(c.perft.leaves === lua.perft.leaves, `perft ${depth}: ${lua.perft.leaves} leaves in Lua, ${c.perft.leaves} in C`);
say(ratio <= bounds.perft_ratio_max, `perft ${depth} takes ${lua.perft.ms.toFixed(0)} ms in Lua (the interpreter in WebAssembly, no JIT) and ${c.perft.ms.toFixed(0)} ms in native C: ${ratio.toFixed(1)} times (bound ${bounds.perft_ratio_max})`);

// CONTROL: one rule changed in the Lua rules
const ctl = run(process.execPath, [luarun, trace, ROOT, games, '0', 'control']);
let cat = -1;
for (let i = 0; i < Math.max(c.lines.length, ctl.lines.length) && cat < 0; i++) if (c.lines[i] !== ctl.lines[i]) cat = i;
say(cat >= 0, cat >= 0 ? `CONTROL: with one rule changed the Lua rules differ from C (first at line ${cat + 1}): caught` : 'CONTROL not caught: the Lua rules with one rule changed print the C lines');

if (opt('json')) {
  mkdirSync(dirname(resolve(opt('json'))), { recursive: true });
  writeFileSync(resolve(opt('json')), JSON.stringify({ games: +games, lines: c.lines.length, perft: { depth: +depth, leaves: c.perft.leaves, c_ms: c.perft.ms, lua_ms: lua.perft.ms, ratio: +ratio.toFixed(2) }, failed }, null, 1));
}
console.log(failed ? `${failed} failed` : 'tramontane rules: all passed');
process.exit(failed ? 1 : 0);
